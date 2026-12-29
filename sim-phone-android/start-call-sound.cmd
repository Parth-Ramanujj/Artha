@echo off
rem Lets Artha talk on the SIM calls of the phone connected by USB. Needed again after each restart of the phone.
setlocal
set ADB=adb
if exist "%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe" set ADB="%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe"
%ADB% -d wait-for-device
%ADB% -d shell "pkill -f '[s]im.CallSound'"
%ADB% -d shell "export CLASSPATH=$(pm path com.openwa.artha.sim | head -1 | cut -d: -f2); setsid nohup app_process / com.openwa.artha.sim.CallSound %1 > /data/local/tmp/artha-call-sound.log 2>&1 < /dev/null & sleep 3; cat /data/local/tmp/artha-call-sound.log"
if "%1"=="" pause
