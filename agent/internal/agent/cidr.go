// Package agent implements the Hirz home-network agent (ADR 0024).
package agent

import (
	"errors"
	"fmt"
	"net/netip"
)

// Limits mirror packages/shared/src/network.ts; the agent re-checks every CIDR it is told to scan.
const (
	MaxCIDRs    = 4
	MinV4Prefix = 20
	MinV6Prefix = 116
)

var privateV4 = []netip.Prefix{
	netip.MustParsePrefix("10.0.0.0/8"),
	netip.MustParsePrefix("172.16.0.0/12"),
	netip.MustParsePrefix("192.168.0.0/16"),
	netip.MustParsePrefix("100.64.0.0/10"),
}
var privateV6 = netip.MustParsePrefix("fc00::/7")

// ErrCIDR is returned for any CIDR the agent refuses to scan.
var ErrCIDR = errors.New("cidr refused")

// CheckCIDR accepts only bounded private ranges given as a network address.
func CheckCIDR(s string) (netip.Prefix, error) {
	p, err := netip.ParsePrefix(s)
	if err != nil {
		return netip.Prefix{}, fmt.Errorf("%w: invalid %q", ErrCIDR, s)
	}
	if p.Masked() != p {
		return netip.Prefix{}, fmt.Errorf("%w: %q has host bits set", ErrCIDR, s)
	}
	addr := p.Addr()
	switch {
	case addr.Is4():
		ok := false
		for _, r := range privateV4 {
			if r.Contains(addr) && p.Bits() >= r.Bits() {
				ok = true
			}
		}
		if !ok {
			return netip.Prefix{}, fmt.Errorf("%w: %q is not private", ErrCIDR, s)
		}
		if p.Bits() < MinV4Prefix {
			return netip.Prefix{}, fmt.Errorf("%w: %q is too large", ErrCIDR, s)
		}
	case addr.Is6() && !addr.Is4In6():
		if !privateV6.Contains(addr) || p.Bits() < privateV6.Bits() {
			return netip.Prefix{}, fmt.Errorf("%w: %q is not private", ErrCIDR, s)
		}
		if p.Bits() < MinV6Prefix {
			return netip.Prefix{}, fmt.Errorf("%w: %q is too large", ErrCIDR, s)
		}
	default:
		return netip.Prefix{}, fmt.Errorf("%w: invalid %q", ErrCIDR, s)
	}
	return p, nil
}

// CheckCIDRs validates a whole list; any refused entry refuses the list.
func CheckCIDRs(list []string) ([]netip.Prefix, error) {
	if len(list) > MaxCIDRs {
		return nil, fmt.Errorf("%w: too many cidrs", ErrCIDR)
	}
	out := make([]netip.Prefix, 0, len(list))
	for _, s := range list {
		p, err := CheckCIDR(s)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, nil
}

// Hosts lists the addresses to probe. For IPv4 prefixes shorter than /31 the network and broadcast
// addresses are skipped.
func Hosts(prefixes []netip.Prefix) []netip.Addr {
	var out []netip.Addr
	seen := map[netip.Addr]bool{}
	for _, p := range prefixes {
		var batch []netip.Addr
		for a := p.Addr(); a.IsValid() && p.Contains(a); a = a.Next() {
			batch = append(batch, a)
		}
		if p.Addr().Is4() && p.Bits() < 31 && len(batch) > 2 {
			batch = batch[1 : len(batch)-1]
		}
		for _, a := range batch {
			if !seen[a] {
				seen[a] = true
				out = append(out, a)
			}
		}
	}
	return out
}

// Allowed reports whether addr is inside one of the prefixes.
func Allowed(prefixes []netip.Prefix, addr netip.Addr) bool {
	for _, p := range prefixes {
		if p.Contains(addr.Unmap()) {
			return true
		}
	}
	return false
}
