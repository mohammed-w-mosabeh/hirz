package agent

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Check from outside (ADR 0024 amendment 2.6e): run once on a computer OUTSIDE the home, with a one-time
// code from the Network page. It tests the home's public address for open TCP ports and reports them.

// TopPorts is the only port list an outside check may use (same list as packages/shared TOP_PORTS).
var TopPorts = []int{
	7, 9, 13, 21, 22, 23, 25, 26, 37, 53, 79, 80, 81, 88, 106, 110, 111, 113, 119, 135, 139, 143, 144, 179, 199,
	389, 427, 443, 444, 445, 465, 513, 514, 515, 543, 544, 548, 554, 587, 631, 646, 873, 990, 993, 995, 1025,
	1026, 1027, 1028, 1029, 1080, 1110, 1433, 1720, 1723, 1755, 1883, 1900, 2000, 2001, 2049, 2121, 2375, 2717,
	3000, 3128, 3306, 3389, 3986, 4899, 5000, 5009, 5051, 5060, 5101, 5190, 5357, 5432, 5631, 5666, 5800, 5900,
	6000, 6001, 6379, 6646, 7070, 8000, 8008, 8009, 8080, 8081, 8443, 8888, 9100, 9999, 10000, 27017, 32768,
	49152,
}

var outsideCodeRE = regexp.MustCompile(`^hirz_out_net_[A-Za-z0-9_-]{1,40}\.[A-Za-z0-9_-]{43}$`)

// OutsideTask is what the server asks for: one public IPv4 and a subset of TopPorts.
type OutsideTask struct {
	NetworkID string `json:"networkId"`
	Target    string `json:"target"`
	Ports     []int  `json:"ports"`
	ExpiresAt int64  `json:"expiresAt"`
}

var cgnat = netip.MustParsePrefix("100.64.0.0/10")

// PublicV4 reports whether a is a globally routable IPv4 address.
func PublicV4(a netip.Addr) bool {
	if !a.Is4() || a.IsPrivate() || a.IsLoopback() || a.IsLinkLocalUnicast() || a.IsMulticast() ||
		a.IsUnspecified() || cgnat.Contains(a) {
		return false
	}
	for _, p := range []string{"0.0.0.0/8", "192.0.0.0/24", "192.0.2.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "240.0.0.0/4"} {
		if netip.MustParsePrefix(p).Contains(a) {
			return false
		}
	}
	return true
}

// Validate refuses anything but one public IPv4 and ports from TopPorts: a server can't widen this.
func (t OutsideTask) Validate(now time.Time) (netip.Addr, error) {
	a, err := netip.ParseAddr(t.Target)
	if err != nil || !PublicV4(a) {
		return netip.Addr{}, errors.New("the server asked for a target that isn't a public IPv4 address: refusing")
	}
	if len(t.Ports) == 0 || len(t.Ports) > len(TopPorts) {
		return netip.Addr{}, errors.New("bad port list: refusing")
	}
	allowed := map[int]bool{}
	for _, p := range TopPorts {
		allowed[p] = true
	}
	for _, p := range t.Ports {
		if !allowed[p] {
			return netip.Addr{}, fmt.Errorf("port %d is not on the fixed list: refusing", p)
		}
	}
	if now.UnixMilli() > t.ExpiresAt {
		return netip.Addr{}, errors.New("the code has expired")
	}
	return a, nil
}

// OutsideProbe tries each port with a TCP connect (no raw sockets), 16 at a time.
func OutsideProbe(ctx context.Context, dial Dialer, a netip.Addr, ports []int, timeout time.Duration) []int {
	var mu sync.Mutex
	var open []int
	sem := make(chan struct{}, 16)
	var wg sync.WaitGroup
	for _, p := range ports {
		wg.Add(1)
		sem <- struct{}{}
		go func(p int) {
			defer wg.Done()
			defer func() { <-sem }()
			c, cancel := context.WithTimeout(ctx, timeout)
			defer cancel()
			conn, err := dial(c, "tcp4", net.JoinHostPort(a.String(), strconv.Itoa(p)))
			if err == nil {
				conn.Close()
				mu.Lock()
				open = append(open, p)
				mu.Unlock()
			}
		}(p)
	}
	wg.Wait()
	sort.Ints(open)
	if open == nil {
		open = []int{}
	}
	return open
}

// Outside runs one check: fetch the task, confirm, probe, report. confirm may refuse (returns false).
func Outside(ctx context.Context, server, code string, hc *http.Client, dial Dialer, confirm func(OutsideTask) bool) ([]int, error) {
	code = strings.TrimSpace(code)
	if !outsideCodeRE.MatchString(code) {
		return nil, errors.New("that is not a Hirz outside-check code")
	}
	// The code travels in the body (like enrolment), never as a reusable bearer token.
	c := &Client{Server: server, HTTP: hc}
	var t OutsideTask
	if err := c.do(ctx, http.MethodPost, "/api/agent/v1/outside/task", map[string]string{"code": code}, &t); err != nil {
		if errors.Is(err, ErrAuth) {
			return nil, errors.New("the code was refused: it may be used or expired (30 minutes)")
		}
		return nil, err
	}
	a, err := t.Validate(time.Now())
	if err != nil {
		return nil, err
	}
	if !confirm(t) {
		return nil, errors.New("cancelled")
	}
	if dial == nil {
		dial = (&net.Dialer{}).DialContext
	}
	open := OutsideProbe(ctx, dial, a, t.Ports, 3*time.Second)
	if err := c.do(ctx, http.MethodPost, "/api/agent/v1/outside/result", map[string]any{"code": code, "openPorts": open}, nil); err != nil {
		if strings.Contains(err.Error(), "inside_network") {
			return open, errors.New("this computer is on your home network, so the result would be wrong: run the check from outside it (for example a laptop on mobile data)")
		}
		return open, err
	}
	return open, nil
}
