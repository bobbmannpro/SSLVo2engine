SSL VO2 Lab - computer program
==============================

FIRST TIME (about 5 minutes)
1. Install Python from https://www.python.org/downloads/
   On the first installer screen, tick "Add python.exe to PATH".
2. Put this whole folder somewhere easy, e.g. Documents\SSL VO2 Lab.

EVERY TIME
1. Double-click start.bat. A black window opens and shows:
   - the address for this computer (http://localhost:8765)
   - the address for your phone (same Wi-Fi)
   - the PIN
2. If Windows asks about the firewall, choose "Allow" for private networks,
   otherwise your phone can't connect.
3. Open the address in Chrome on the computer and/or your phone. Enter the PIN once.
4. Keep the black window open while you work. Close it to stop.

WHERE THINGS ARE SAVED (in the "data" folder next to this file)
- ssl-vo2-data.json  : all clients and tests
- backups\YYYY-MM-DD.json : one dated copy per day
- captures\          : CardioCoach port recordings
- config.json        : PIN and KORR export folder

KORR FILES
In the app: Settings > Computer > set the folder where KORR saves its CSV exports.
Then in a test's data step, tap the file under "From the computer".

SIMULATOR (practice without the CardioCoach) - added 2026-12-02
Settings > Computer > Simulator: tick "Use simulated CardioCoach data", pick a speed (1x-20x)
and the VO2 max to simulate. Start a test's clock: live tiles (HR, VO2, RER, VE) and a chart
appear under the clock on phone and computer. End the test, wait ~2.5 min (sim time) for recovery
until the light says done, then 📥 > "Use the recording" to build the report from it.
At speeds above 1x the test clock runs faster too.

PORT RECORDER (read-only)
Settings > Computer > CardioCoach port recorder. Close the KORR program first.
It only listens and saves what the device sends. Don't use it during a client test.

PRIVACY
The data folder holds client health data. Don't email it or put it on GitHub.
