package agent

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"os"
	"sort"
	"strconv"
	"sync"
	"syscall"
	"time"
)

// Device is one host found on the LAN, as reported to the server.
type Device struct {
	IP        string `json:"ip"`
	MAC       string `json:"mac,omitempty"`
	Hostname  string `json:"hostname,omitempty"`
	OpenPorts []int  `json:"openPorts"`
}

// Dialer abstracts TCP connects so scans can be tested without a network.
type Dialer func(ctx context.Context, network, address string) (net.Conn, error)

// Scanner runs discovery and port scans inside the allowed prefixes only.
type Scanner struct {
	Prefixes     []netip.Prefix
	Ports        []int
	ProbePorts   []int
	ProbeTimeout time.Duration
	PortTimeout  time.Duration
	Concurrency  int
	Dial         Dialer
	ReadARP      func() map[netip.Addr]string
	LookupAddr   func(ctx context.Context, addr string) ([]string, error)
}

// DefaultProbePorts are tried to decide whether a host is up (and to fill the ARP cache).
var DefaultProbePorts = []int{80, 443, 22, 445, 53, 8080, 62078}

// NewScanner builds a scanner with real network access.
func NewScanner(prefixes []netip.Prefix, ports []int) *Scanner {
	d := &net.Dialer{}
	return &Scanner{
		Prefixes:     prefixes,
		Ports:        ports,
		ProbePorts:   DefaultProbePorts,
		ProbeTimeout: 300 * time.Millisecond,
		PortTimeout:  500 * time.Millisecond,
		Concurrency:  64,
		Dial:         d.DialContext,
		ReadARP:      readProcARP,
		LookupAddr:   net.DefaultResolver.LookupAddr,
	}
}

func readProcARP() map[netip.Addr]string {
	f, err := os.Open("/proc/net/arp")
	if err != nil {
		return map[netip.Addr]string{}
	}
	defer f.Close()
	return ParseARP(f)
}

// ErrOutside means a connect to an address outside the allowed prefixes was attempted (a bug guard).
var ErrOutside = errors.New("address outside the registered networks")

// connect returns open=true on success and alive=true on success or an active refusal.
func (s *Scanner) connect(ctx context.Context, ip netip.Addr, port int, timeout time.Duration) (open, alive bool, err error) {
	if !Allowed(s.Prefixes, ip) {
		return false, false, ErrOutside
	}
	c, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	conn, e := s.Dial(c, "tcp", net.JoinHostPort(ip.String(), strconv.Itoa(port)))
	if e == nil {
		_ = conn.Close()
		return true, true, nil
	}
	return false, errors.Is(e, syscall.ECONNREFUSED), nil
}

func (s *Scanner) pool(ctx context.Context, n int, work func(i int)) {
	conc := s.Concurrency
	if conc <= 0 {
		conc = 1
	}
	sem := make(chan struct{}, conc)
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		if ctx.Err() != nil {
			break
		}
		sem <- struct{}{}
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			defer func() { <-sem }()
			work(i)
		}(i)
	}
	wg.Wait()
}

// Scan discovers live hosts and their open ports. It never touches an address outside s.Prefixes.
func (s *Scanner) Scan(ctx context.Context) ([]Device, error) {
	hosts := Hosts(s.Prefixes)
	alive := make([]bool, len(hosts))
	var guard error
	var mu sync.Mutex
	s.pool(ctx, len(hosts), func(i int) {
		for _, p := range s.ProbePorts {
			_, up, err := s.connect(ctx, hosts[i], p, s.ProbeTimeout)
			if err != nil {
				mu.Lock()
				guard = err
				mu.Unlock()
				return
			}
			if up {
				alive[i] = true
				return
			}
		}
	})
	if guard != nil {
		return nil, guard
	}
	macs := map[netip.Addr]string{}
	if s.ReadARP != nil {
		macs = s.ReadARP()
	}
	var live []netip.Addr
	for i, h := range hosts {
		if alive[i] || macs[h] != "" {
			live = append(live, h)
		}
	}
	devices := make([]Device, len(live))
	type job struct{ host, port int }
	var jobs []job
	for i := range live {
		for _, p := range s.Ports {
			jobs = append(jobs, job{i, p})
		}
	}
	open := make([][]int, len(live))
	s.pool(ctx, len(jobs), func(k int) {
		j := jobs[k]
		if ok, _, _ := s.connect(ctx, live[j.host], j.port, s.PortTimeout); ok {
			mu.Lock()
			open[j.host] = append(open[j.host], j.port)
			mu.Unlock()
		}
	})
	for i, h := range live {
		ports := open[i]
		if ports == nil {
			ports = []int{}
		}
		sort.Ints(ports)
		devices[i] = Device{IP: h.String(), MAC: macs[h], OpenPorts: ports, Hostname: s.hostname(ctx, h)}
	}
	return devices, ctx.Err()
}

func (s *Scanner) hostname(ctx context.Context, ip netip.Addr) string {
	if s.LookupAddr == nil {
		return ""
	}
	c, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	names, err := s.LookupAddr(c, ip.String())
	if err != nil || len(names) == 0 {
		return ""
	}
	n := names[0]
	if len(n) > 0 && n[len(n)-1] == '.' {
		n = n[:len(n)-1]
	}
	if len(n) > 200 {
		n = n[:200]
	}
	return n
}
