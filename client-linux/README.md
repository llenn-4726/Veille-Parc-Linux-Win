# Veille-Parc client for Linux

*[Version française](README.fr.md)*

The agent reads the PC's resources and sends a report to the admin application every 5 seconds. It does not collect files, processes or passwords. It does not look for other devices.

## Setup and launch

1. On the admin computer, start Veille-Parc and sign in. In **Pair a client**, note the admin IP address and copy the pairing code.
2. On the Linux client computer, unzip the ZIP file.
3. Run `./veille-parc-client`. The program installs itself in `~/.local/bin`, then a window asks for the admin IPv4 address and the pairing code. The window is in French when the Linux session is in French, in English otherwise.
4. Click **Save and start**. The setup window closes; the reporting agent starts separately in the background and sends measurements every 5 seconds.

The agent is added to the Linux session startup (`~/.config/autostart/veille-parc-client.desktop`): it resumes after a reboot without asking for setup again. To change the address or the code, run `~/.local/bin/veille-parc-client --configure`. To stop the agent temporarily, end "veille-parc-client" in the System Monitor; to disable its automatic start, delete the `.desktop` file above. After 15 seconds without a report, the PC shows as offline in the dashboard.

Only one agent runs per session: starting the client again while it is running does not create a duplicate. A new configuration (`--configure`) is applied by the running agent at the next report, without a restart. The `client.conf` file, which contains the pairing code, is readable only by the user.

## Network security

The admin server listens on TCP port 38741 and requires the pairing code. Allow this port only from the trusted local network. HTTP reports are not encrypted: do not expose this port to the Internet or to a public network.

This binary is built for Linux x86_64 and uses GTK 3 for its setup form. The source code and its Cargo manifest are in `source/`.
