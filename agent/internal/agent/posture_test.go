package agent

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// fakeSys answers commands by their joined argv and files by path; everything else fails.
func fakeSys(goos string, cmds map[string]string, files map[string]string, env map[string]string, uid int) Sys {
	return Sys{
		GOOS: goos,
		Run: func(_ context.Context, name string, args ...string) (string, error) {
			key := strings.Join(append([]string{name}, args...), " ")
			if out, ok := cmds[key]; ok {
				return out, nil
			}
			return "", errors.New("not found")
		},
		ReadFile: func(p string) ([]byte, error) {
			if v, ok := files[p]; ok {
				return []byte(v), nil
			}
			return nil, os.ErrNotExist
		},
		Getenv: func(k string) string { return env[k] },
		UID:    uid,
	}
}

func TestCollectLinux(t *testing.T) {
	s := fakeSys("linux", map[string]string{
		"findmnt -n -o SOURCE /":                                   "/dev/mapper/luks-abc[/@]\n",
		"lsblk -n -s -o TYPE /dev/mapper/luks-abc":                 "crypt\npart\ndisk\n",
		"systemctl is-active firewalld":                            "inactive\n",
		"systemctl is-active nftables":                             "inactive\n",
		"gsettings get org.gnome.desktop.screensaver lock-enabled": "false\n",
		"id -Gn": "mona adm sudo\n",
	}, map[string]string{
		"/etc/os-release":                     "NAME=\"Ubuntu\"\nID=ubuntu\nVERSION_ID=\"24.04\"\n",
		"/etc/ufw/ufw.conf":                   "# comment\nENABLED=yes\n",
		"/etc/apt/apt.conf.d/20auto-upgrades": "APT::Periodic::Update-Package-Lists \"1\";\nAPT::Periodic::Unattended-Upgrade \"1\";\n",
	}, map[string]string{"XDG_CURRENT_DESKTOP": "ubuntu:GNOME"}, 1000)
	r := CollectPosture(context.Background(), s)
	if r.OS != "linux" || r.OSVersion == nil || *r.OSVersion != "ubuntu 24.04" {
		t.Fatalf("os: %+v", r)
	}
	want := map[string]string{
		"disk_encryption": Yes, "firewall": Yes, "screen_lock": No, "auto_updates": Yes, "standard_user": No,
	}
	for k, v := range want {
		if r.Checks[k] != v {
			t.Errorf("%s = %s, want %s", k, r.Checks[k], v)
		}
	}
	if r.PendingUpdates != nil {
		t.Error("pending updates are not read on Linux")
	}
}

func TestCollectLinuxUnknowns(t *testing.T) {
	// Nothing answers: every check is unknown rather than a guess; root is never a standard user.
	r := CollectPosture(context.Background(), fakeSys("linux", nil, nil, map[string]string{}, 0))
	for _, k := range []string{"disk_encryption", "firewall", "screen_lock", "auto_updates"} {
		if r.Checks[k] != Unknown {
			t.Errorf("%s = %s, want unknown", k, r.Checks[k])
		}
	}
	if r.Checks["standard_user"] != No || r.OSVersion != nil {
		t.Errorf("root: %+v", r)
	}
}

func TestCollectMac(t *testing.T) {
	s := fakeSys("darwin", map[string]string{
		"sw_vers -productVersion": "15.2\n",
		"fdesetup status":         "FileVault is On.\n",
		"/usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate":                             "Firewall is disabled. (State = 0)\n",
		"sysadminctl -screenLock status":                                                               "2026-12-01 sysadminctl[1:2] screenLock delay is immediate\n",
		"defaults read /Library/Preferences/com.apple.SoftwareUpdate AutomaticallyInstallMacOSUpdates": "0\n",
		"id -Gn": "staff everyone localaccounts\n",
	}, nil, nil, 501)
	r := CollectPosture(context.Background(), s)
	want := map[string]string{
		"disk_encryption": Yes, "firewall": No, "screen_lock": Yes, "auto_updates": No, "standard_user": Yes,
	}
	for k, v := range want {
		if r.Checks[k] != v {
			t.Errorf("%s = %s, want %s", k, r.Checks[k], v)
		}
	}
	if r.OS != "macos" || *r.OSVersion != "15.2" {
		t.Fatalf("os: %+v", r)
	}
}

func TestCollectWindows(t *testing.T) {
	cv := `HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion`
	s := fakeSys("windows", map[string]string{
		"reg query " + cv + " /v CurrentBuild":   "\r\n" + cv + "\r\n    CurrentBuild    REG_SZ    22631\r\n",
		"reg query " + cv + " /v DisplayVersion": "\r\n" + cv + "\r\n    DisplayVersion    REG_SZ    23H2\r\n",
		"powershell -NoProfile -NonInteractive -Command (New-Object -ComObject Shell.Application).NameSpace('C:').Self.ExtendedProperty('System.Volume.BitLockerProtection')": "2\r\n",
		"powershell -NoProfile -NonInteractive -Command Get-NetFirewallProfile | ForEach-Object { $_.Enabled }":                                                               "True\r\nTrue\r\nTrue\r\n",
		`reg query HKLM\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings /v PauseUpdatesExpiryTime`:                                                                               "    PauseUpdatesExpiryTime    REG_SZ    2099-01-01T00:00:00Z\r\n",
		"whoami /groups /fo csv /nh": `"BUILTIN\Users","Alias","S-1-5-32-545","Mandatory group"` + "\r\n",
	}, nil, nil, 0)
	r := CollectPosture(context.Background(), s)
	want := map[string]string{
		"disk_encryption": No, "firewall": Yes, "screen_lock": Unknown, "auto_updates": No, "standard_user": Yes,
	}
	for k, v := range want {
		if r.Checks[k] != v {
			t.Errorf("%s = %s, want %s", k, r.Checks[k], v)
		}
	}
	if r.OS != "windows" || *r.OSVersion != "11 23H2 (22631)" {
		t.Fatalf("os: %+v", *r.OSVersion)
	}
}

func TestParsers(t *testing.T) {
	cases := []struct{ name, got, want string }{
		{"lsblk plain", parseLsblkTypes("part\ndisk\n"), No},
		{"lsblk lvm on luks", parseLsblkTypes("lvm\ncrypt\npart\ndisk"), Yes},
		{"lsblk empty", parseLsblkTypes(""), Unknown},
		{"ufw no", parseUfwConf("ENABLED=no"), No},
		{"ufw missing", parseUfwConf(""), Unknown},
		{"kde default", parseKdeAutolock("\n"), Yes},
		{"kde off", parseKdeAutolock("false"), No},
		{"apt off", parseAptAutoUpgrades(`APT::Periodic::Unattended-Upgrade "0";`), No},
		{"apt absent", parseAptAutoUpgrades(""), No},
		{"filevault garbage", parseFileVault("error"), Unknown},
		{"mac fw state 1", parseMacFirewall("Firewall is enabled. (State = 1)"), Yes},
		{"screen off", parseMacScreenLock("screenLock is off"), No},
		{"bitlocker on locked", parseBitLocker("6"), Yes},
		{"bitlocker suspended", parseBitLocker("5"), No},
		{"bitlocker encrypting", parseBitLocker("3"), Unknown},
		{"win fw one off", parseWinFirewall("True False True"), No},
		{"win fw junk", parseWinFirewall("Access denied"), Unknown},
		{"win admin", parseWinGroups(`"BUILTIN\Administrators","Alias","S-1-5-32-544","Group used for deny only"`), No},
		{"win groups empty", parseWinGroups(""), Unknown},
		{"wu policy off", windowsAutoUpdates("0x1", "", time.Now()), No},
		{"wu pause expired", windowsAutoUpdates("", "2020-01-01T00:00:00Z", time.Now()), Yes},
		{"groups wheel", parseGroups("mona wheel", []string{"wheel"}), No},
	}
	for _, c := range cases {
		if c.got != c.want {
			t.Errorf("%s: got %s, want %s", c.name, c.got, c.want)
		}
	}
	if regValue("ERROR: The system was unable to find the specified registry key or value.") != "" {
		t.Error("regValue on error")
	}
	if windowsVersion("19045", "22H2") != "10 22H2 (19045)" || windowsVersion("x", "") != "" {
		t.Error("windowsVersion")
	}
}

func TestPostureEnrollAndSend(t *testing.T) {
	code := "hirz_pst_enroll_" + strings.Repeat("a", 43)
	var got PostureReport
	var auth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		switch r.URL.Path {
		case "/api/agent/v1/posture/enroll":
			var body map[string]string
			_ = json.Unmarshal(b, &body)
			if body["code"] != code {
				w.WriteHeader(401)
				return
			}
			_, _ = w.Write([]byte(`{"deviceId":"dev_1","token":"hirz_pst_` + strings.Repeat("t", 43) + `"}`))
		case "/api/agent/v1/posture":
			auth = r.Header.Get("Authorization")
			_ = json.Unmarshal(b, &got)
			w.WriteHeader(204)
		}
	}))
	defer srv.Close()
	ctx := context.Background()
	if _, err := PostureEnroll(ctx, srv.URL, "hirz_agt_enroll_x", "linux/amd64", nil); err == nil {
		t.Fatal("accepted a network-agent code")
	}
	if _, err := PostureEnroll(ctx, srv.URL, "hirz_pst_enroll_"+strings.Repeat("b", 43), "linux/amd64", nil); err == nil ||
		!strings.Contains(err.Error(), "refused") {
		t.Fatalf("refused code: %v", err)
	}
	st, err := PostureEnroll(ctx, srv.URL, code+"\n", "linux/amd64", nil)
	if err != nil || st.DeviceID != "dev_1" {
		t.Fatalf("enroll: %v %+v", err, st)
	}
	path := filepath.Join(t.TempDir(), "p", "posture.json")
	if err := SavePostureState(path, st); err != nil {
		t.Fatal(err)
	}
	if fi, _ := os.Stat(path); fi.Mode().Perm() != 0o600 {
		t.Errorf("state mode %v", fi.Mode().Perm())
	}
	back, err := LoadPostureState(path)
	if err != nil || back != st {
		t.Fatalf("load: %v", err)
	}
	c := &Client{Server: srv.URL, Token: st.Token}
	r := PostureReport{Version: "t", OS: "linux", Checks: map[string]string{"firewall": Yes}}
	if err := c.SendPosture(ctx, r); err != nil {
		t.Fatal(err)
	}
	if auth != "Bearer "+st.Token || got.Checks["firewall"] != Yes {
		t.Errorf("sent %q %+v", auth, got)
	}
}

func TestPostureStatePath(t *testing.T) {
	env := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	p, _ := PostureStatePath(env(map[string]string{"HIRZ_AGENT_STATE": "/s/agent.json"}))
	if p != filepath.Join("/s", "posture.json") {
		t.Error(p)
	}
	p, _ = PostureStatePath(env(map[string]string{"HIRZ_POSTURE_STATE": "/x.json", "HOME": "/h"}))
	if p != "/x.json" {
		t.Error(p)
	}
	if _, err := PostureStatePath(env(nil)); err == nil {
		t.Error("no home")
	}
}
