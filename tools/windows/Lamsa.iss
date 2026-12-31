; ============================================================
;  Lamsa Local — Inno Setup 6 (مجاني) لتوزيع نسخة ويندوز
;  يُبنى بواسطة tools/windows/build-installer.ps1
; ============================================================
#ifndef AppVersion
  #define AppVersion "3.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\..\dist\Lamsa Local-win32-x64"
#endif

[Setup]
AppId={{8AC35FF2-9EB8-4344-8C94-788169E320DD}
AppName=Lamsa Desktop
AppVersion={#AppVersion}
AppPublisher=Lamsa
DefaultDirName={autopf}\Lamsa Local
DefaultGroupName=Lamsa Desktop
DisableProgramGroupPage=yes
OutputDir=..\..\dist\installer
OutputBaseFilename=Lamsa-Setup-{#AppVersion}
SetupIconFile=..\..\ops\icons\icon.ico
VersionInfoVersion={#AppVersion}.0
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=admin
CloseApplications=yes
RestartApplications=no
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayName=Lamsa Desktop
UninstallDisplayIcon={app}\Lamsa Local.exe

[Languages]
Name: "arabic"; MessagesFile: "compiler:Languages\Arabic.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "إنشاء أيقونة على سطح المكتب"; GroupDescription: "أيقونات:"
Name: "serverstartup"; Description: "تشغيل خدمة المطعم تلقائياً مع Windows"; GroupDescription: "الخدمة:"; Flags: checkedonce

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Lamsa Desktop"; Filename: "{app}\Lamsa Local.exe"
Name: "{group}\مجلد بيانات Lamsa"; Filename: "%LOCALAPPDATA%\Lamsa Desktop\data"
Name: "{autodesktop}\Lamsa Desktop"; Filename: "{app}\Lamsa Local.exe"; Tasks: desktopicon
Name: "{userstartup}\Lamsa Server"; Filename: "{app}\Lamsa Local.exe"; Parameters: "--server"; WorkingDir: "{app}"; Tasks: serverstartup

[Run]
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Lamsa Local"" dir=in action=allow protocol=TCP localport=8787 profile=private"; Flags: runhidden; StatusMsg: "فتح منفذ Lamsa في جدار الحماية..."
Filename: "{app}\Lamsa Local.exe"; Parameters: "--server"; Description: "تشغيل خدمة المطعم بالخلفية"; Flags: nowait runhidden runasoriginaluser; StatusMsg: "تشغيل خدمة المطعم..."
Filename: "{app}\Lamsa Local.exe"; Description: "تشغيل Lamsa Desktop"; Flags: nowait postinstall skipifsilent runasoriginaluser

[UninstallRun]
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Lamsa Local"""; Flags: runhidden

; لا نحذف بيانات المطعم عند إلغاء التثبيت.
; البيانات في %LOCALAPPDATA%\Lamsa Desktop\data وتبقى للنسخ/الاستعادة.
