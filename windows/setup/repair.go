//go:build windows

package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"fmt"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// Upgrade only known program files. Identity, vault, service config and
// remote installations never participate in the replacement.
type update struct {
	path          string
	before, after []byte
}

func repair(dir string) error {
	archive, e := zip.NewReader(bytes.NewReader(payload), int64(len(payload)))
	if e != nil {
		return e
	}
	for _, p := range []string{dir, filepath.Join(dir, "scripts"), filepath.Join(dir, "web")} {
		a, e := windows.GetFileAttributes(ptr(p))
		if e != nil || a&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
			return failed
		}
	}
	var changes []update
	for entry, hash := range map[string]string{
		"scripts/pc-pipe.mjs":    "577ed2fa763019fb607c40dcecc6f8bb3fd783ba7ba2edc34f67ad9d02ce41e6",
		"scripts/pc-broker.mjs":  "dfc424ca7b2791d0c0e67de6d087c3a4f946887370e81a8d4d7f74ce94f00e98",
		"scripts/pc-service.mjs": "028391032ca4e2699491c40ef3d5e5d55e98afa0bd02f340093214e8f1e80a76",
		"scripts/pc-web.mjs":     "", "web/pc.html": "", "web/pc.js": "",
	} {
		path := filepath.Join(dir, entry)
		next, e := fs.ReadFile(archive, entry)
		if e != nil {
			return e
		}
		var old []byte
		a, e := windows.GetFileAttributes(ptr(path))
		if e == nil {
			if a&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
				return failed
			}
			old, e = os.ReadFile(path)
			if e != nil {
				return e
			}
			if bytes.Equal(old, next) {
				continue
			}
			if hash == "" || fmt.Sprintf("%x", sha256.Sum256(old)) != hash {
				return failed
			}
		} else if !os.IsNotExist(e) || hash != "" {
			return failed
		}
		changes = append(changes, update{path, old, next})
	}
	if len(changes) == 0 {
		return nil
	}
	m, e := mgr.Connect()
	if e != nil {
		return e
	}
	defer m.Disconnect()
	s, e := m.OpenService(name)
	if e != nil {
		return e
	}
	defer s.Close()
	c, e := s.Config()
	if e != nil || !strings.EqualFold(strings.Trim(c.BinaryPathName, "\""), filepath.Join(dir, "RelayVaultHost.exe")) || !strings.EqualFold(c.ServiceStartName, `NT SERVICE\RelayVaultPC`) {
		return failed
	}
	replace := func(target string, b []byte) error {
		if b == nil {
			return os.Remove(target)
		}
		f, e := os.CreateTemp(filepath.Dir(target), "rv-update-*")
		if e != nil {
			return e
		}
		defer os.Remove(f.Name())
		_, e = f.Write(b)
		ce := f.Close()
		if e != nil || ce != nil {
			return failed
		}
		return windows.MoveFileEx(ptr(f.Name()), ptr(target), windows.MOVEFILE_REPLACE_EXISTING|windows.MOVEFILE_WRITE_THROUGH)
	}
	if _, e = s.Control(svc.Stop); e != nil {
		return e
	}
	if e = wait(s, svc.Stopped); e != nil {
		return e
	}

	applied := 0
	for _, item := range changes {
		if e = replace(item.path, item.after); e != nil {
			break
		}
		applied++
	}
	if applied == len(changes) && s.Start() == nil && wait(s, svc.Running) == nil {
		return nil
	}
	s.Control(svc.Stop)
	if wait(s, svc.Stopped) == nil {
		for i := applied - 1; i >= 0; i-- {
			if replace(changes[i].path, changes[i].before) != nil {
				return failed
			}
		}
		s.Start()
	}
	return failed
}
