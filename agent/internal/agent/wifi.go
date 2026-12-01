package agent

import (
	"context"
	"os/exec"
	"strings"
	"time"
	"unicode/utf8"
)

// Wifi is the Wi-Fi network the agent's computer is connected to (ADR 0024 amendment 2.6c).
type Wifi struct {
	SSID     string `json:"ssid"`
	Security string `json:"security"`
}

// splitTerse splits one line of `nmcli -t` output on unescaped ':' and unescapes "\:" and "\\".
func splitTerse(line string) []string {
	var fields []string
	var b strings.Builder
	for i := 0; i < len(line); i++ {
		switch c := line[i]; {
		case c == '\\' && i+1 < len(line):
			i++
			b.WriteByte(line[i])
		case c == ':':
			fields = append(fields, b.String())
			b.Reset()
		default:
			b.WriteByte(c)
		}
	}
	return append(fields, b.String())
}

// ClassifySecurity maps nmcli's SECURITY column ("WPA2 WPA3", "WPA1", "WEP", "", "--") to Hirz's enum.
func ClassifySecurity(s string) string {
	u := strings.ToUpper(s)
	switch {
	case strings.Contains(u, "WPA3") || strings.Contains(u, "SAE") || strings.Contains(u, "OWE"):
		return "wpa3"
	case strings.Contains(u, "WPA2") || strings.Contains(u, "802.1X"):
		return "wpa2"
	case strings.Contains(u, "WPA"):
		return "wpa"
	case strings.Contains(u, "WEP"):
		return "wep"
	case strings.TrimSpace(u) == "" || strings.TrimSpace(u) == "--":
		return "open"
	}
	return "unknown"
}

// ParseNmcliWifi returns the active network from `nmcli -t -f ACTIVE,SSID,SECURITY dev wifi list`.
func ParseNmcliWifi(out string) (Wifi, bool) {
	for _, line := range strings.Split(out, "\n") {
		f := splitTerse(strings.TrimRight(line, "\r"))
		if len(f) != 3 || f[0] != "yes" || f[1] == "" {
			continue
		}
		ssid := f[1]
		if !utf8.ValidString(ssid) {
			ssid = strings.ToValidUTF8(ssid, "?")
		}
		if len(ssid) > 64 {
			ssid = ssid[:64]
			for !utf8.ValidString(ssid) {
				ssid = ssid[:len(ssid)-1]
			}
		}
		return Wifi{SSID: ssid, Security: ClassifySecurity(f[2])}, true
	}
	return Wifi{}, false
}

// readNmcliWifi runs nmcli (argument array, no shell, 3 s, no rescan). Missing nmcli → nothing.
func readNmcliWifi(ctx context.Context) *Wifi {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "nmcli", "-t", "-f", "ACTIVE,SSID,SECURITY", "dev", "wifi", "list", "--rescan", "no").Output()
	if err != nil {
		return nil
	}
	if w, ok := ParseNmcliWifi(string(out)); ok {
		return &w
	}
	return nil
}
