package agent

import (
	"bufio"
	"context"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Device check-in (ADR 0030 amendment 30b). Each check runs a fixed, read-only command (never a shell)
// and parses its output; anything unexpected is "unknown", never a guess. Parsers are pure so they're
// tested on every platform.

// Answer values, as the server expects them.
const (
	Yes     = "yes"
	No      = "no"
	Unknown = "unknown"
)

// PostureReport is what `hirz-agent posture run` sends.
type PostureReport struct {
	Version        string            `json:"version"`
	OS             string            `json:"os"`
	OSVersion      *string           `json:"osVersion"`
	Checks         map[string]string `json:"checks"`
	PendingUpdates *int              `json:"pendingUpdates"`
}

// Sys is the system the collectors read: commands and files (replaced in tests).
type Sys struct {
	GOOS     string
	Run      func(ctx context.Context, name string, args ...string) (string, error)
	ReadFile func(path string) ([]byte, error)
	Getenv   func(string) string
	UID      int
}

// RealSys runs commands with a timeout and returns stdout+stderr (some tools print to stderr).
func RealSys(goos string) Sys {
	return Sys{
		GOOS: goos,
		Run: func(ctx context.Context, name string, args ...string) (string, error) {
			ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
			defer cancel()
			out, err := exec.CommandContext(ctx, name, args...).CombinedOutput()
			return string(out), err
		},
		ReadFile: os.ReadFile,
		Getenv:   os.Getenv,
		UID:      os.Getuid(),
	}
}

// CollectPosture reads the checks for the current system.
func CollectPosture(ctx context.Context, s Sys) PostureReport {
	r := PostureReport{Version: Version, Checks: map[string]string{}}
	switch s.GOOS {
	case "linux":
		r.OS = "linux"
		r.OSVersion = opt(parseOSRelease(readOr(s, "/etc/os-release")))
		r.Checks["disk_encryption"] = linuxDisk(ctx, s)
		r.Checks["firewall"] = linuxFirewall(ctx, s)
		r.Checks["screen_lock"] = linuxScreenLock(ctx, s)
		r.Checks["auto_updates"] = linuxAutoUpdates(ctx, s)
		r.Checks["standard_user"] = standardUser(ctx, s, []string{"sudo", "wheel", "admin"})
	case "darwin":
		r.OS = "macos"
		r.OSVersion = opt(strings.TrimSpace(run(ctx, s, "sw_vers", "-productVersion")))
		r.Checks["disk_encryption"] = parseFileVault(run(ctx, s, "fdesetup", "status"))
		r.Checks["firewall"] = parseMacFirewall(run(ctx, s, "/usr/libexec/ApplicationFirewall/socketfilterfw", "--getglobalstate"))
		r.Checks["screen_lock"] = parseMacScreenLock(run(ctx, s, "sysadminctl", "-screenLock", "status"))
		r.Checks["auto_updates"] = parseDefaultsBool(run(ctx, s, "defaults", "read",
			"/Library/Preferences/com.apple.SoftwareUpdate", "AutomaticallyInstallMacOSUpdates"))
		r.Checks["standard_user"] = standardUser(ctx, s, []string{"admin"})
	case "windows":
		r.OS = "windows"
		cv := `HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion`
		r.OSVersion = opt(windowsVersion(
			regValue(run(ctx, s, "reg", "query", cv, "/v", "CurrentBuild")),
			regValue(run(ctx, s, "reg", "query", cv, "/v", "DisplayVersion")),
		))
		r.Checks["disk_encryption"] = parseBitLocker(ps(ctx, s,
			"(New-Object -ComObject Shell.Application).NameSpace('C:').Self.ExtendedProperty('System.Volume.BitLockerProtection')"))
		r.Checks["firewall"] = parseWinFirewall(ps(ctx, s, "Get-NetFirewallProfile | ForEach-Object { $_.Enabled }"))
		r.Checks["auto_updates"] = windowsAutoUpdates(
			regValue(run(ctx, s, "reg", "query", `HKLM\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU`, "/v", "NoAutoUpdate")),
			regValue(run(ctx, s, "reg", "query", `HKLM\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings`, "/v", "PauseUpdatesExpiryTime")),
			time.Now(),
		)
		// Windows has no cheap, reliable way to read the lock-on-wake policy: the user answers it.
		r.Checks["screen_lock"] = Unknown
		r.Checks["standard_user"] = parseWinGroups(run(ctx, s, "whoami", "/groups", "/fo", "csv", "/nh"))
	}
	return r
}

func run(ctx context.Context, s Sys, name string, args ...string) string {
	out, err := s.Run(ctx, name, args...)
	if err != nil && out == "" {
		return ""
	}
	return out
}

func ps(ctx context.Context, s Sys, command string) string {
	return run(ctx, s, "powershell", "-NoProfile", "-NonInteractive", "-Command", command)
}

func readOr(s Sys, path string) string {
	b, err := s.ReadFile(path)
	if err != nil {
		return ""
	}
	return string(b)
}

func opt(v string) *string {
	v = strings.TrimSpace(v)
	if v == "" {
		return nil
	}
	if len(v) > 40 {
		v = v[:40]
	}
	return &v
}

// ---- Linux ----

// parseOSRelease → "ubuntu 24.04" from /etc/os-release.
func parseOSRelease(text string) string {
	kv := map[string]string{}
	sc := bufio.NewScanner(strings.NewReader(text))
	for sc.Scan() {
		k, v, ok := strings.Cut(sc.Text(), "=")
		if ok {
			kv[k] = strings.Trim(v, `"'`)
		}
	}
	return strings.TrimSpace(kv["ID"] + " " + kv["VERSION_ID"])
}

func linuxDisk(ctx context.Context, s Sys) string {
	src := strings.TrimSpace(run(ctx, s, "findmnt", "-n", "-o", "SOURCE", "/"))
	if i := strings.IndexByte(src, '['); i >= 0 { // btrfs subvolume: /dev/mapper/x[/@]
		src = src[:i]
	}
	if !strings.HasPrefix(src, "/dev/") {
		return Unknown
	}
	return parseLsblkTypes(run(ctx, s, "lsblk", "-n", "-s", "-o", "TYPE", src))
}

// parseLsblkTypes: the root device and its parents; any "crypt" layer means encrypted.
func parseLsblkTypes(out string) string {
	types := strings.Fields(out)
	if len(types) == 0 {
		return Unknown
	}
	for _, t := range types {
		if t == "crypt" {
			return Yes
		}
	}
	return No
}

func linuxFirewall(ctx context.Context, s Sys) string {
	ufw := parseUfwConf(readOr(s, "/etc/ufw/ufw.conf"))
	active := func(unit string) bool {
		return strings.TrimSpace(run(ctx, s, "systemctl", "is-active", unit)) == "active"
	}
	if ufw == Yes || active("firewalld") || active("nftables") {
		return Yes
	}
	return ufw // "no" when ufw is installed but disabled; "unknown" when there's no ufw
}

// parseUfwConf reads ENABLED= from /etc/ufw/ufw.conf.
func parseUfwConf(text string) string {
	for _, line := range strings.Split(text, "\n") {
		if v, ok := strings.CutPrefix(strings.TrimSpace(line), "ENABLED="); ok {
			switch strings.ToLower(strings.Trim(v, `"'`)) {
			case "yes":
				return Yes
			case "no":
				return No
			}
		}
	}
	return Unknown
}

func linuxScreenLock(ctx context.Context, s Sys) string {
	desktop := strings.ToUpper(s.Getenv("XDG_CURRENT_DESKTOP"))
	if strings.Contains(desktop, "KDE") {
		for _, tool := range []string{"kreadconfig6", "kreadconfig5"} {
			out, err := s.Run(ctx, tool, "--file", "kscreenlockerrc", "--group", "Daemon", "--key", "Autolock")
			if err == nil {
				return parseKdeAutolock(out)
			}
		}
		return Unknown
	}
	return parseBoolWord(run(ctx, s, "gsettings", "get", "org.gnome.desktop.screensaver", "lock-enabled"))
}

// parseKdeAutolock: KDE locks automatically unless Autolock=false (empty = the default, on).
func parseKdeAutolock(out string) string {
	switch strings.TrimSpace(out) {
	case "false":
		return No
	case "", "true":
		return Yes
	}
	return Unknown
}

func parseBoolWord(out string) string {
	switch strings.TrimSpace(out) {
	case "true":
		return Yes
	case "false":
		return No
	}
	return Unknown
}

func linuxAutoUpdates(ctx context.Context, s Sys) string {
	if apt, err := s.ReadFile("/etc/apt/apt.conf.d/20auto-upgrades"); err == nil {
		return parseAptAutoUpgrades(string(apt))
	}
	for _, unit := range []string{"dnf-automatic.timer", "dnf-automatic-install.timer", "dnf5-automatic.timer"} {
		if strings.TrimSpace(run(ctx, s, "systemctl", "is-enabled", unit)) == "enabled" {
			return Yes
		}
	}
	if _, err := s.ReadFile("/etc/dnf/dnf.conf"); err == nil {
		return No // Fedora-family without an automatic-updates timer
	}
	if _, err := s.ReadFile("/etc/apt/sources.list"); err == nil {
		return No // Debian-family without 20auto-upgrades
	}
	return Unknown
}

var aptUnattendedRE = regexp.MustCompile(`APT::Periodic::Unattended-Upgrade\s+"(\d+)"`)

func parseAptAutoUpgrades(text string) string {
	m := aptUnattendedRE.FindStringSubmatch(text)
	if m == nil || m[1] == "0" {
		return No
	}
	return Yes
}

// standardUser: root, or membership of an admin group, means "no".
func standardUser(ctx context.Context, s Sys, adminGroups []string) string {
	if s.GOOS != "windows" && s.UID == 0 {
		return No
	}
	out := strings.TrimSpace(run(ctx, s, "id", "-Gn"))
	if out == "" {
		return Unknown
	}
	return parseGroups(out, adminGroups)
}

func parseGroups(out string, adminGroups []string) string {
	for _, g := range strings.Fields(out) {
		for _, a := range adminGroups {
			if g == a {
				return No
			}
		}
	}
	return Yes
}

// ---- macOS ----

func parseFileVault(out string) string {
	switch {
	case strings.Contains(out, "FileVault is On"):
		return Yes
	case strings.Contains(out, "FileVault is Off"):
		return No
	}
	return Unknown
}

func parseMacFirewall(out string) string {
	o := strings.ToLower(out)
	switch {
	case strings.Contains(o, "enabled") || strings.Contains(o, "state = 1") || strings.Contains(o, "state = 2"):
		return Yes
	case strings.Contains(o, "disabled") || strings.Contains(o, "state = 0"):
		return No
	}
	return Unknown
}

func parseMacScreenLock(out string) string {
	switch {
	case strings.Contains(out, "screenLock is off"):
		return No
	case strings.Contains(out, "screenLock delay is"):
		return Yes
	}
	return Unknown
}

func parseDefaultsBool(out string) string {
	switch strings.TrimSpace(out) {
	case "1", "true", "YES":
		return Yes
	case "0", "false", "NO":
		return No
	}
	return Unknown
}

// ---- Windows ----

// regValue extracts the data of the single value `reg query … /v X` printed ("" if absent).
func regValue(out string) string {
	for _, line := range strings.Split(out, "\n") {
		f := strings.Fields(line)
		if len(f) >= 3 && strings.HasPrefix(f[1], "REG_") {
			return strings.Join(f[2:], " ")
		}
	}
	return ""
}

func windowsVersion(build, display string) string {
	b, err := strconv.Atoi(strings.TrimSpace(build))
	if err != nil {
		return ""
	}
	name := "10"
	if b >= 22000 {
		name = "11"
	}
	return strings.TrimSpace(name + " " + display + " (" + strconv.Itoa(b) + ")")
}

// parseBitLocker: Shell BitLockerProtection — 1 on, 6 on (locked); 0 unencryptable, 2 off, 5 suspended.
func parseBitLocker(out string) string {
	switch strings.TrimSpace(out) {
	case "1", "6":
		return Yes
	case "0", "2", "5":
		return No
	}
	return Unknown
}

// parseWinFirewall: one True/False per profile (Domain, Private, Public); all must be on.
func parseWinFirewall(out string) string {
	vals := strings.Fields(out)
	if len(vals) == 0 {
		return Unknown
	}
	for _, v := range vals {
		switch strings.ToLower(v) {
		case "true", "1":
		case "false", "0":
			return No
		default:
			return Unknown
		}
	}
	return Yes
}

// windowsAutoUpdates: off by policy, or paused until a future date, is "no".
func windowsAutoUpdates(noAutoUpdate, pauseUntil string, now time.Time) string {
	if strings.EqualFold(strings.TrimSpace(noAutoUpdate), "0x1") {
		return No
	}
	if p := strings.TrimSpace(pauseUntil); p != "" {
		if t, err := time.Parse(time.RFC3339, p); err == nil && t.After(now) {
			return No
		}
	}
	return Yes
}

// parseWinGroups: the well-known Administrators SID in `whoami /groups` (also when not elevated).
func parseWinGroups(out string) string {
	if strings.TrimSpace(out) == "" {
		return Unknown
	}
	if strings.Contains(out, "S-1-5-32-544") {
		return No
	}
	return Yes
}
