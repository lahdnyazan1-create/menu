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
AppName=Lamsa Local
AppVersion={#AppVersion}
AppPublisher=Lamsa
DefaultDirName={autopf}\Lamsa Local
DefaultGroupName=Lamsa Local
DisableProgramGroupPage=yes
OutputDir=..\..\dist\installer
OutputBaseFilename=Lamsa-Setup-{#AppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayIcon={app}\Lamsa Local.exe

[Languages]
Name: "arabic"; MessagesFile: "compiler:Languages\Arabic.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "إنشاء أيقونة على سطح المكتب"; GroupDescription: "أيقونات:"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Lamsa Local"; Filename: "{app}\Lamsa Local.exe"
Name: "{group}\مجلد بيانات Lamsa"; Filename: "%LOCALAPPDATA%\Lamsa Desktop\data"
Name: "{autodesktop}\Lamsa Local"; Filename: "{app}\Lamsa Local.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Lamsa Local.exe"; Description: "تشغيل Lamsa Local"; Flags: nowait postinstall skipifsilent

; لا نحذف بيانات المطعم عند إلغاء التثبيت.
; البيانات في %LOCALAPPDATA%\Lamsa Desktop\data وتبقى للنسخ/الاستعادة.
