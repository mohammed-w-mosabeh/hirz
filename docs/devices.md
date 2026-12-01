# Devices and check-ins

The **Devices** page lists your phones, tablets and computers. Each device has a few yes / no / not
sure questions with a "how to check" guide for its system; every "no" becomes a task (ADR 0030).

Laptops and desktops can also **check in**: the Hirz agent reads five settings itself and keeps them
current:

| Check             | Linux                                                             | macOS                              | Windows                                 |
| ----------------- | ----------------------------------------------------------------- | ---------------------------------- | --------------------------------------- |
| Automatic updates | `20auto-upgrades` (Debian/Ubuntu), `dnf-automatic` timer (Fedora) | `AutomaticallyInstallMacOSUpdates` | update policy and pause date (registry) |
| Disk encryption   | a `crypt` layer under `/` (`findmnt`, `lsblk`)                    | `fdesetup status`                  | BitLocker protection of `C:`            |
| Firewall          | ufw enabled, or firewalld / nftables active                       | Application Firewall state         | all three firewall profiles on          |
| Screen lock       | GNOME `lock-enabled`, KDE `Autolock`                              | `sysadminctl -screenLock status`   | not read: answer it yourself            |
| Standard account  | not root and not in `sudo` / `wheel` / `admin`                    | not in `admin`                     | not in Administrators (`S-1-5-32-544`)  |

Anything the agent can't read for sure is reported as "unknown" and your own answer stays. The agent
runs these fixed commands without a shell, needs no administrator rights, and sends only the answers,
the system name and version, and its own version. It never scans the network in this mode, and the
check-in token can only post check-ins for that one device.

## Set up

1. Build or download `hirz-agent` for the computer:

   ```sh
   cd agent
   CGO_ENABLED=0 go build -trimpath -o hirz-agent ./cmd/hirz-agent          # this computer
   GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -o hirz-agent.exe ./cmd/hirz-agent
   GOOS=darwin  GOARCH=arm64 CGO_ENABLED=0 go build -trimpath -o hirz-agent-mac ./cmd/hirz-agent
   ```

2. On the Devices page, open the computer's card and choose **Connect the agent**. Save the code to
   `code.txt` (valid for one hour, shown once).
3. On that computer:

   ```sh
   hirz-agent posture run --dry-run      # see exactly what would be sent
   hirz-agent posture enroll --server https://hirz.example --code-file ./code.txt
   rm code.txt
   hirz-agent posture run
   ```

   The token is stored in `posture.json` (mode 0600) next to the agent state:
   `$HIRZ_POSTURE_STATE`, else `$XDG_CONFIG_HOME/hirz-agent/`, `%APPDATA%\hirz-agent\` on Windows, or
   `~/.config/hirz-agent/`.

## Run it daily

- **Linux (cron):** `crontab -e`, then `17 12 * * * /usr/local/bin/hirz-agent posture run`
  (or a systemd user timer).
- **macOS (launchd):** save as `~/Library/LaunchAgents/org.hirz.posture.plist`, then
  `launchctl load ~/Library/LaunchAgents/org.hirz.posture.plist`:

  ```xml
  <?xml version="1.0" encoding="UTF-8"?>
  <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
  <plist version="1.0"><dict>
    <key>Label</key><string>org.hirz.posture</string>
    <key>ProgramArguments</key>
    <array><string>/usr/local/bin/hirz-agent</string><string>posture</string><string>run</string></array>
    <key>StartCalendarInterval</key><dict><key>Hour</key><integer>12</integer></dict>
  </dict></plist>
  ```

- **Windows (Task Scheduler):**
  `schtasks /Create /SC DAILY /ST 12:17 /TN "Hirz check-in" /TR "C:\Tools\hirz-agent.exe posture run"`

## Disconnect

**Disconnect** on the device card revokes the token at once; the answers stay as your own. **New
code** connects another installation and replaces the old token on its first enrolment.
