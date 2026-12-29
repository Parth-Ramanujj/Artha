@echo off
rem Takes back what setup-no-cable.cmd allowed.
setlocal
set ADB=adb
if exist "%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe" set ADB="%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe"
%ADB% -d wait-for-device
%ADB% -d shell pm revoke com.openwa.artha.sim android.permission.WRITE_SECURE_SETTINGS
%ADB% -d shell settings put global adb_wifi_enabled 0
%ADB% -d shell settings delete global adb_allowed_connection_time
%ADB% -d shell "pkill -f '[s]im.CallSound'"
echo Now press "Revoke USB debugging authorisations" in the developer options of the phone, so it forgets the app's key.
if "%1"=="" pause
