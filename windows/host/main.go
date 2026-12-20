//go:build windows

package main

import (
	"bufio"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"os"
	"os/exec"
	"path/filepath"
	"time"
	"unsafe"
)

type host struct{}

func (host) Execute(_ []string, requests <-chan svc.ChangeRequest, status chan<- svc.Status) (bool, uint32) {
	status <- svc.Status{State: svc.StartPending, WaitHint: 25000}
	fail := func() (bool, uint32) { return true, 1 }
	// Assign the host before starting Node so all descendants inherit the job.
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return fail()
	}
	var limits windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err = windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		return fail()
	}
	if windows.AssignProcessToJobObject(job, windows.CurrentProcess()) != nil {
		return fail()
	}
	exe, err := os.Executable()
	if err != nil {
		return fail()
	}
	dir := filepath.Dir(exe)
	cmd := exec.Command(filepath.Join(dir, "node.exe"), "scripts/pc-service.mjs")
	cmd.Dir = dir
	for _, k := range []string{"SystemRoot", "SystemDrive", "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "USERNAME", "USERDOMAIN", "ComSpec", "windir", "OS", "PROCESSOR_ARCHITECTURE"} {
		cmd.Env = append(cmd.Env, k+"="+os.Getenv(k))
	}
	cmd.Env = append(cmd.Env, "TEMP="+filepath.Join(dir, "store", "tmp"), "TMP="+filepath.Join(dir, "store", "tmp"))
	in, err := cmd.StdinPipe()
	if err != nil {
		return fail()
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return fail()
	}
	if cmd.Start() != nil {
		return fail()
	}
	ready := make(chan bool, 1)
	go func() {
		s := bufio.NewScanner(out)
		ready <- s.Scan() && s.Text() == "READY"
		for s.Scan() {
		}
		close(ready)
	}()
	select {
	case ok := <-ready:
		if !ok {
			return fail()
		}
	case <-time.After(20 * time.Second):
		return fail()
	}
	running := svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	status <- running
	for {
		select {
		case r := <-requests:
			switch r.Cmd {
			case svc.Interrogate:
				status <- running
			case svc.Stop, svc.Shutdown:
				status <- svc.Status{State: svc.StopPending, WaitHint: 7000}
				in.Close()
				select {
				case <-ready:
					cmd.Wait()
				case <-time.After(5 * time.Second):
				}
				return false, 0
			}
		case <-ready:
			return fail()
		}
	}
}
func main() {
	if svc.Run("RelayVaultPC", host{}) != nil {
		os.Exit(1)
	}
}
