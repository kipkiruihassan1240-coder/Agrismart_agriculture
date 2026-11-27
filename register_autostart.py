"""Register AgriSmart as Windows Task Scheduler entry only (no NSSM/GUI)."""
import os, subprocess, getpass, socket, time

BASE    = os.path.dirname(os.path.abspath(__file__))
PYTHONW = os.path.join(BASE, ".venv", "Scripts", "pythonw.exe")
APP     = os.path.join(BASE, "app.py")

domain   = os.environ.get("USERDOMAIN", os.environ.get("COMPUTERNAME",""))
username = getpass.getuser()
full_user = f"{domain}\\{username}"

XML = f"""<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>AgriSmart Flask — auto-starts at login</Description></RegistrationInfo>
  <Triggers>
    <LogonTrigger><Enabled>true</Enabled><UserId>{full_user}</UserId></LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>{full_user}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <Enabled>true</Enabled><Hidden>true</Hidden>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>{PYTHONW}</Command>
      <Arguments>{APP}</Arguments>
      <WorkingDirectory>{BASE}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>"""

xml_path = os.path.join(os.environ.get("TEMP", "C:\\Temp"), "agrismart_task.xml")
with open(xml_path, "w", encoding="utf-16") as f:
    f.write(XML)

subprocess.run(["schtasks","/Delete","/TN","AgriSmart Server","/F"], capture_output=True)
r = subprocess.run(["schtasks","/Create","/XML",xml_path,"/TN","AgriSmart Server","/F"],
                   capture_output=True, text=True)
print(r.stdout.strip() or r.stderr.strip())
if r.returncode == 0:
    print("Task Scheduler: Flask will auto-start at every login.")

# Get IP
try:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.connect(("8.8.8.8",80)); ip = s.getsockname()[0]; s.close()
except: ip = "YOUR-PC-IP"

print(f"\nLocal URL   : http://127.0.0.1:5000/portal")
print(f"Network URL : http://{ip}:5000/portal")
print(f"Share link  : http://{ip}:5000/portal")
