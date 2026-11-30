; Nexuzy PMS Windows installer template.
; installer/build-installer.js fills the {{PLACEHOLDERS}} and compiles this file.
; The payload already contains node.exe and production node_modules, so the
; target PC does not need Node.js, npm or an internet connection.

#define MyAppName "Nexuzy PMS"
#define MyAppVersion "{{APP_VERSION}}"
#define MyAppPublisher "Nexuzy Lab"
#define MyAppURL "https://nexuzy.in"
#define MyAppExeName "Nexuzy PMS.vbs"

[Setup]
AppId={{8F3C1A52-7E4B-4C9D-9A31-6B2E5D7C4A18}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
DefaultDirName={localappdata}\Programs\Nexuzy PMS
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
LicenseFile={{LICENSE}}
InfoBeforeFile=..\TERMS.txt
OutputDir={{OUTPUT_DIR}}
OutputBaseFilename=Nexuzy-PMS-Setup-{#MyAppVersion}{{SETUP_SUFFIX}}
SetupIconFile={{ICON}}
UninstallDisplayIcon={app}\nexuzy.ico
; lzma2/max decompresses in far less memory than ultra64, so setup also
; completes on 4 GB Windows 11 laptops instead of failing while unpacking.
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; x64compatible also runs on Windows 11 on ARM (the bundled x64 runtime is
; emulated); plain x64 refused to install on those machines.
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
; PrepareToInstall stops our own node.exe, so the Restart Manager is not needed
; and cannot block the upgrade on a busy Windows 11 desktop.
CloseApplications=no
RestartApplications=no
UsedUserAreasWarning=no
SetupLogging=yes
VersionInfoVersion={{VERSION4}}
VersionInfoCompany={#MyAppPublisher}
VersionInfoDescription=Nexuzy PMS installer
VersionInfoProductName={#MyAppName}
VersionInfoProductVersion={#MyAppVersion}

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: checkedonce
Name: "autostart"; Description: "Start Nexuzy PMS (and its built-in DNS server) when Windows starts"; GroupDescription: "Startup:"; Flags: checkedonce

[Files]
; data\, uploads, backups and .env are never part of the payload, so upgrades
; leave the hotel's database and uploaded logos untouched.
Source: "{{PAYLOAD}}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs restartreplace

[InstallDelete]
; Remove the previous version's program files before copying the new ones. Inno
; only overwrites files that exist in both versions, so without this an upgrade
; leaves renamed or deleted source files behind (the "old code still on disk"
; report). Hotel data, uploads, backups and .env live outside these folders.
Type: filesandordirs; Name: "{app}\server"
Type: filesandordirs; Name: "{app}\public"
Type: filesandordirs; Name: "{app}\docs"
Type: filesandordirs; Name: "{app}\scripts"
Type: filesandordirs; Name: "{app}\node"
Type: filesandordirs; Name: "{app}\node_modules"
Type: files; Name: "{app}\package.json"
Type: files; Name: "{app}\package-lock.json"
Type: files; Name: "{app}\Nexuzy PMS.vbs"
Type: files; Name: "{app}\start.bat"
Type: files; Name: "{app}\enable-lan-firewall.bat"

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\{#MyAppExeName}"""; WorkingDir: "{app}"; IconFilename: "{app}\nexuzy.ico"; Comment: "Hotel, restaurant and property management"
Name: "{group}\Uninstall {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\{#MyAppExeName}"""; WorkingDir: "{app}"; IconFilename: "{app}\nexuzy.ico"; Tasks: desktopicon
Name: "{userstartup}\{#MyAppName}"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\{#MyAppExeName}"""; WorkingDir: "{app}"; IconFilename: "{app}\nexuzy.ico"; Tasks: autostart

[Run]
Filename: "{sys}\wscript.exe"; Parameters: """{app}\{#MyAppExeName}"""; WorkingDir: "{app}"; Description: "Launch {#MyAppName}"; Flags: postinstall nowait skipifsilent
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\enable-lan-firewall.ps1"""; StatusMsg: "Configuring Windows Firewall for Nexuzy PMS (DNS port 53)..."; Flags: runhidden waituntilterminated

[UninstallRun]
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Nexuzy PMS DNS (UDP 53)"""; Flags: runhidden; RunOnceId: "DnsUdpRule"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Nexuzy PMS DNS (TCP 53)"""; Flags: runhidden; RunOnceId: "DnsTcpRule"

[UninstallDelete]
; Everything the app writes outside the database. The hotel database itself is
; removed only when the user confirms it below.
Type: files; Name: "{app}\data\runtime.json"
Type: files; Name: "{app}\data\launch-hidden.vbs"
Type: files; Name: "{app}\.env"
Type: filesandordirs; Name: "{app}\logs"
Type: filesandordirs; Name: "{app}\tmp"
Type: filesandordirs; Name: "{app}\update"
Type: filesandordirs; Name: "{app}\test"
Type: filesandordirs; Name: "{app}\installer"
Type: files; Name: "{app}\theme-light-dashboard.png"
Type: files; Name: "{app}\theme-light-restaurant.png"
Type: dirifempty; Name: "{app}\data"
; The runtime binaries are locked while the app runs; these entries are applied
; after the normal uninstall, so a stopped app leaves nothing behind.
Type: files; Name: "{app}\node\node.exe"
Type: files; Name: "{app}\node_modules\sqlite3\build\Release\node_sqlite3.node"
Type: files; Name: "{app}\node_modules\sqlite3\build\Release\sqlite3.dll"
Type: dirifempty; Name: "{app}\node"
Type: dirifempty; Name: "{app}\node_modules"
Type: dirifempty; Name: "{app}"

[Code]
function GetRunningPid(): Integer;
var
  RuntimeFile: string;
  Content: AnsiString;
  P, I: Integer;
  Digits: string;
begin
  Result := 0;
  RuntimeFile := ExpandConstant('{app}\data\runtime.json');
  if not FileExists(RuntimeFile) then exit;
  if not LoadStringFromFile(RuntimeFile, Content) then exit;

  P := Pos('"pid"', Content);
  if P = 0 then exit;
  P := P + 5;
  while (P <= Length(Content)) and (Content[P] <> ':') do Inc(P);
  Inc(P);
  while (P <= Length(Content)) and
        ((Content[P] = ' ') or (Content[P] = #9) or (Content[P] = #13) or (Content[P] = #10)) do Inc(P);

  Digits := '';
  while (P <= Length(Content)) and (Content[P] >= '0') and (Content[P] <= '9') do
  begin
    Digits := Digits + Content[P];
    Inc(P);
  end;
  if Digits <> '' then Result := StrToIntDef(Digits, 0);
end;

function IsNodeProcess(Pid: Integer): Boolean;
var
  ResultCode: Integer;
  OutputFile: string;
  Output: AnsiString;
begin
  Result := False;
  OutputFile := ExpandConstant('{tmp}\nexuzy-tasklist.txt');
  if Exec(ExpandConstant('{cmd}'),
          '/C tasklist /FI "PID eq ' + IntToStr(Pid) + '" /FO CSV /NH > "' + OutputFile + '"',
          '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
  begin
    if LoadStringFromFile(OutputFile, Output) then
      Result := Pos('node.exe', Lowercase(Output)) > 0;
    DeleteFile(OutputFile);
  end;
end;

procedure KillAppProcesses();
var
  ResultCode: Integer;
  AppPath: String;
begin
  AppPath := ExpandConstant('{app}');
  // node.exe and node_sqlite3.node stay open while the app runs, which is what
  // produced the "try again / skip" prompts during an update. Kill only node.exe
  // processes started from this installation.
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -NonInteractive -Command "Get-Process node -ErrorAction SilentlyContinue | ' +
    'Where-Object { $_.Path -and $_.Path.StartsWith(''' + AppPath + ''', ''OrdinalIgnoreCase'') } | ' +
    'Stop-Process -Force -ErrorAction SilentlyContinue"',
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Sleep(1500);
end;

procedure StopRunningServer();
var
  Pid, ResultCode: Integer;
begin
  Pid := GetRunningPid();
  if (Pid > 0) and IsNodeProcess(Pid) then
  begin
    Exec(ExpandConstant('{cmd}'), '/C taskkill /PID ' + IntToStr(Pid) + ' /T /F',
         '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    Sleep(1200);
  end;
  // The saved PID can be missing or stale after a manual start, so also stop
  // any node.exe that belongs to this installation before files are replaced.
  KillAppProcesses();
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  // Only a verified node.exe process from this installation is stopped, so an
  // unrelated program that reused a stale PID is never touched.
  StopRunningServer();
  Result := '';
end;

function InitializeSetup(): Boolean;
begin
  Result := True;
  // Per-user installs need a writable profile folder. Windows 11 with a
  // redirected or locked profile otherwise fails later with a vague error.
  if not DirExists(ExpandConstant('{localappdata}')) then
  begin
    MsgBox('Nexuzy PMS could not find your Windows user profile folder.' + #13#10 +
           'Sign in to Windows with a normal user account and run the setup again.',
           mbError, MB_OK);
    Result := False;
  end;
end;

procedure RemoveHotelData();
begin
  DelTree(ExpandConstant('{app}\data'), True, True, True);
  DelTree(ExpandConstant('{app}\backups'), True, True, True);
  DelTree(ExpandConstant('{app}\public\uploads'), True, True, True);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Answer: Integer;
begin
  // Close the running PMS before removing files, otherwise node.exe and the
  // SQLite WAL handles keep the installation locked.
  if CurUninstallStep = usUninstall then
  begin
    StopRunningServer();
    // In-app uninstall passes /DELETEDATA=1 only after the user explicitly
    // confirmed, so a silent uninstall never destroys bookings by surprise.
    if ExpandConstant('{param:DELETEDATA|0}') = '1' then
    begin
      RemoveHotelData();
    end
    else
    begin
      // Hotel data is deliberately kept by default so a reinstall/upgrade never
      // destroys bookings or invoices. Program files are always removed.
      Answer := MsgBox('Also delete the hotel database, uploaded logos and backups?' + #13#10 +
                       'Choose No to keep the data for a future reinstall.',
                       mbConfirmation, MB_YESNO or MB_DEFBUTTON2);
      if Answer = IDYES then
        RemoveHotelData();
    end;
  end;
end;
