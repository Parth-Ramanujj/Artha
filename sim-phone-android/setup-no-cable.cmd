@echo off
rem Once per phone, with the cable. From then on Artha SIM starts the call sound helper by itself, over Wi-Fi.
rem Only for your own phone: the app may then run commands as the user of USB debugging. Undo: undo-no-cable.cmd.
setlocal
set ADB=adb
if exist "%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe" set ADB="%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe"
echo Connect the phone by USB, unlock it, put it on Wi-Fi and open Artha SIM.
%ADB% -d wait-for-device
rem Opens debugging on a port of the phone until the "usb" below. The app asks there to be let in.
%ADB% -d tcpip 5555 >nul
ping -n 4 127.0.0.1 >nul
%ADB% -d wait-for-device
%ADB% -d shell pm grant com.openwa.artha.sim android.permission.WRITE_SECURE_SETTINGS || goto refused
rem Without this Android forgets the app's key after 7 days (developer options: "Disable adb authorization timeout").
%ADB% -d shell settings put global adb_allowed_connection_time 0
%ADB% -d shell "pkill -f '[s]im.CallSound'"

echo.
echo 1 of 2. The phone asks "Allow USB debugging?": tick "Always allow", then press Allow.
call :started
set FIRST=%ERRORLEVEL%
%ADB% -d usb >nul
if not %FIRST%==0 goto late

echo 2 of 2. The phone asks "Allow wireless debugging on this network?": tick "Always allow", then press Allow.
call :started
if errorlevel 1 goto late
echo.
echo DONE. You can take the cable out. After a restart: unlock the phone once while it is on Wi-Fi.
goto end

:started
for /l %%i in (1,1,60) do (
  ping -n 3 127.0.0.1 >nul
  %ADB% -d wait-for-device
  %ADB% -d shell "pgrep -f '[s]im.CallSound'" >nul 2>nul && exit /b 0
)
exit /b 1

:late
echo.
echo NOT DONE: nothing was allowed within two minutes, or this phone keeps the sound of calls to itself.
echo Open Artha SIM, look whether it says "Connected", and run this again.
goto end

:refused
%ADB% -d usb >nul
echo.
echo NOT DONE: the phone did not give the permission. Is Artha SIM installed? Some phones also want
echo "USB debugging (Security settings)" switched on in the developer options.

:end
if "%1"=="" pause
