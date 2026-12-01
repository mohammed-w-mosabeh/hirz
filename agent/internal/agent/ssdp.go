package agent

import (
	"bufio"
	"bytes"
	"context"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"
)

// SSDPReply is one answer to an M-SEARCH.
type SSDPReply struct {
	Addr     netip.Addr
	Server   string
	Location string
	ST       string
	USN      string
}

// ParseSSDP reads an HTTPU response.
func ParseSSDP(b []byte) (SSDPReply, bool) {
	res, err := http.ReadResponse(bufio.NewReader(bytes.NewReader(b)), nil)
	if err != nil {
		return SSDPReply{}, false
	}
	_ = res.Body.Close()
	cut := func(s string) string {
		s = strings.TrimSpace(s)
		if len(s) > 300 {
			s = s[:300]
		}
		return s
	}
	server := cut(res.Header.Get("Server"))
	if len(server) > 120 {
		server = server[:120]
	}
	return SSDPReply{Server: server, Location: cut(res.Header.Get("Location")), ST: cut(res.Header.Get("St")), USN: cut(res.Header.Get("Usn"))}, true
}

const mSearch = "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: ssdp:all\r\n\r\n"

// DiscoverSSDP returns replies from responders inside allowed (others are ignored).
func DiscoverSSDP(ctx context.Context, conn PacketConn, allowed []netip.Prefix, wait time.Duration) []SSDPReply {
	var out []SSDPReply
	to := &net.UDPAddr{IP: net.IPv4(239, 255, 255, 250), Port: 1900}
	collect(ctx, conn, to, []byte(mSearch), wait, func(from netip.Addr, b []byte) {
		if !Allowed(allowed, from) || len(out) >= 1000 {
			return
		}
		if r, ok := ParseSSDP(b); ok {
			r.Addr = from
			out = append(out, r)
		}
	})
	return out
}

// IsIGD reports whether the reply advertises an Internet Gateway Device.
func (r SSDPReply) IsIGD() bool {
	return strings.Contains(r.ST, "InternetGatewayDevice") || strings.Contains(r.USN, "InternetGatewayDevice")
}
