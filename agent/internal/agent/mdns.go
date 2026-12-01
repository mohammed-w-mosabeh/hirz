package agent

import (
	"context"
	"encoding/binary"
	"errors"
	"net"
	"net/netip"
	"strings"
	"time"
)

// mDNS discovery (ADR 0024 amendment 2.6b): one query, then collect A/AAAA answers for a few seconds.

var mdnsServices = []string{
	"_services._dns-sd._udp.local", "_http._tcp.local", "_ipp._tcp.local", "_googlecast._tcp.local",
	"_airplay._tcp.local", "_smb._tcp.local", "_hap._tcp.local", "_spotify-connect._tcp.local",
}

const (
	typeA    = 1
	typePTR  = 12
	typeAAAA = 28
)

// BuildQuery encodes a DNS query for PTR records of the given names (mDNS: id 0, QU bit not set).
func BuildQuery(names []string) []byte {
	b := make([]byte, 12)
	binary.BigEndian.PutUint16(b[4:], uint16(len(names)))
	for _, n := range names {
		for _, label := range strings.Split(strings.TrimSuffix(n, "."), ".") {
			b = append(b, byte(len(label)))
			b = append(b, label...)
		}
		b = append(b, 0, 0, typePTR, 0, 1)
	}
	return b
}

var errDNS = errors.New("bad dns message")

// readName decodes a possibly compressed name starting at off; returns the name and the offset after it.
func readName(msg []byte, off int) (string, int, error) {
	var labels []string
	end := -1
	for hops := 0; hops < 20; hops++ {
		if off >= len(msg) {
			return "", 0, errDNS
		}
		l := int(msg[off])
		switch {
		case l == 0:
			if end < 0 {
				end = off + 1
			}
			return strings.Join(labels, "."), end, nil
		case l&0xc0 == 0xc0:
			if off+1 >= len(msg) {
				return "", 0, errDNS
			}
			if end < 0 {
				end = off + 2
			}
			off = int(binary.BigEndian.Uint16(msg[off:]) & 0x3fff)
		default:
			if off+1+l > len(msg) || l > 63 {
				return "", 0, errDNS
			}
			labels = append(labels, string(msg[off+1:off+1+l]))
			off += 1 + l
		}
	}
	return "", 0, errDNS
}

// HostAddr is an address record from an mDNS answer.
type HostAddr struct {
	Name string
	Addr netip.Addr
}

// ParseAnswers returns the A/AAAA records in a DNS message (answers and additionals).
func ParseAnswers(msg []byte) ([]HostAddr, error) {
	if len(msg) < 12 {
		return nil, errDNS
	}
	qd := int(binary.BigEndian.Uint16(msg[4:]))
	rr := int(binary.BigEndian.Uint16(msg[6:])) + int(binary.BigEndian.Uint16(msg[8:])) + int(binary.BigEndian.Uint16(msg[10:]))
	off := 12
	for i := 0; i < qd; i++ {
		_, next, err := readName(msg, off)
		if err != nil || next+4 > len(msg) {
			return nil, errDNS
		}
		off = next + 4
	}
	var out []HostAddr
	for i := 0; i < rr && i < 500; i++ {
		name, next, err := readName(msg, off)
		if err != nil || next+10 > len(msg) {
			return out, errDNS
		}
		typ := binary.BigEndian.Uint16(msg[next:])
		rdlen := int(binary.BigEndian.Uint16(msg[next+8:]))
		data := next + 10
		if data+rdlen > len(msg) {
			return out, errDNS
		}
		if typ == typeA && rdlen == 4 {
			out = append(out, HostAddr{name, netip.AddrFrom4([4]byte(msg[data : data+4]))})
		} else if typ == typeAAAA && rdlen == 16 {
			out = append(out, HostAddr{name, netip.AddrFrom16([16]byte(msg[data : data+16]))})
		}
		off = data + rdlen
	}
	return out, nil
}

// PacketConn is the multicast socket abstraction (tests use a fake).
type PacketConn interface {
	WriteTo(b []byte, addr net.Addr) (int, error)
	ReadFrom(b []byte) (int, net.Addr, error)
	SetReadDeadline(t time.Time) error
	Close() error
}

// collect sends one datagram and reads replies until the deadline.
func collect(ctx context.Context, conn PacketConn, to net.Addr, msg []byte, wait time.Duration, each func(from netip.Addr, b []byte)) {
	defer conn.Close()
	if _, err := conn.WriteTo(msg, to); err != nil {
		return
	}
	deadline := time.Now().Add(wait)
	_ = conn.SetReadDeadline(deadline)
	buf := make([]byte, 9000)
	for ctx.Err() == nil && time.Now().Before(deadline) {
		n, from, err := conn.ReadFrom(buf)
		if err != nil {
			return
		}
		if ua, ok := from.(*net.UDPAddr); ok {
			if a, ok := netip.AddrFromSlice(ua.IP); ok {
				each(a.Unmap(), append([]byte(nil), buf[:n]...))
			}
		}
	}
}

// DiscoverMDNS returns addresses (inside allowed) with their .local names.
func DiscoverMDNS(ctx context.Context, conn PacketConn, allowed []netip.Prefix, wait time.Duration) map[netip.Addr]string {
	out := map[netip.Addr]string{}
	to := &net.UDPAddr{IP: net.IPv4(224, 0, 0, 251), Port: 5353}
	collect(ctx, conn, to, BuildQuery(mdnsServices), wait, func(from netip.Addr, b []byte) {
		recs, _ := ParseAnswers(b)
		for _, r := range recs {
			if Allowed(allowed, r.Addr) && strings.HasSuffix(r.Name, ".local") {
				out[r.Addr.Unmap()] = trimName(r.Name)
			}
		}
		if Allowed(allowed, from) {
			if _, ok := out[from]; !ok {
				out[from] = ""
			}
		}
	})
	return out
}

func trimName(n string) string {
	n = strings.TrimSuffix(n, ".")
	if len(n) > 200 {
		n = n[:200]
	}
	return n
}
