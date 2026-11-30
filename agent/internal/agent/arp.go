package agent

import (
	"bufio"
	"io"
	"net/netip"
	"strings"
)

// ParseARP reads a Linux /proc/net/arp table and returns IP → MAC for complete entries.
//
//	IP address       HW type     Flags       HW address            Mask     Device
//	192.168.1.1      0x1         0x2         aa:bb:cc:dd:ee:ff     *        eth0
func ParseARP(r io.Reader) map[netip.Addr]string {
	out := map[netip.Addr]string{}
	sc := bufio.NewScanner(r)
	first := true
	for sc.Scan() {
		if first {
			first = false
			continue
		}
		f := strings.Fields(sc.Text())
		if len(f) < 4 {
			continue
		}
		ip, err := netip.ParseAddr(f[0])
		if err != nil || f[2] == "0x0" {
			continue
		}
		mac := strings.ToLower(f[3])
		if mac == "00:00:00:00:00:00" || len(mac) != 17 {
			continue
		}
		out[ip] = mac
	}
	return out
}
