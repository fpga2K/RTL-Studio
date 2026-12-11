#!/usr/bin/env python3
"""Package RTL Studio into a Marketplace-ready .vsix archive."""

import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PKG = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))

NAME = PKG["name"]
VSIX_BASE = "rtl-studio"
PUBLISHER = PKG["publisher"]
VERSION = PKG["version"]
DISPLAY_NAME = PKG["displayName"]
DESCRIPTION = PKG["description"]
OUT_VSIX = ROOT / f"{VSIX_BASE}-{VERSION}.vsix"

CONTENT_TYPES = """<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json" />
  <Default Extension=".js" ContentType="application/javascript" />
  <Default Extension=".css" ContentType="text/css" />
  <Default Extension=".md" ContentType="text/markdown" />
  <Default Extension=".png" ContentType="image/png" />
  <Default Extension=".svg" ContentType="image/svg+xml" />
  <Default Extension=".txt" ContentType="text/plain" />
  <Default Extension=".vsixmanifest" ContentType="text/xml" />
</Types>
"""

VSIX_MANIFEST = f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="{NAME}" Version="{VERSION}" Publisher="{PUBLISHER}" />
    <DisplayName>{DISPLAY_NAME}</DisplayName>
    <Description xml:space="preserve">{DESCRIPTION}</Description>
    <Tags>systemverilog,verilog,vhdl,hdl,rtl,fpga,asic,schematic,yosys,slang,ghdl</Tags>
    <Categories>Programming Languages,Visualization,Linters,Formatters</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="{PKG['engines']['vscode']}" />
      <Property Id="Microsoft.VisualStudio.Services.Branding.Color" Value="#0f1c31" />
      <Property Id="Microsoft.VisualStudio.Services.Branding.Theme" Value="dark" />
    </Properties>
    <Icon>extension/media/icon.png</Icon>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/media/icon.png" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Changelog" Path="extension/CHANGELOG.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true" />
  </Assets>
</PackageManifest>
"""

INCLUDE_FILES = [
    "package.json",
    "README.md",
    "USER_GUIDE.md",
    "CHANGELOG.md",
    "LICENSE",
    "language-configuration-sv.json",
    "language-configuration-vhdl.json",
]
for sub in ("src", "media", "syntaxes", "scripts"):
    sub_dir = ROOT / sub
    if sub_dir.exists():
        for p in sorted(sub_dir.rglob("*")):
            if p.is_file():
                INCLUDE_FILES.append(p.relative_to(ROOT).as_posix())

with zipfile.ZipFile(OUT_VSIX, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    zf.writestr("[Content_Types].xml", CONTENT_TYPES)
    zf.writestr("extension.vsixmanifest", VSIX_MANIFEST)
    for rel in INCLUDE_FILES:
        zf.write(ROOT / rel, f"extension/{rel}")

print(f"Built {OUT_VSIX} ({OUT_VSIX.stat().st_size} bytes, {len(INCLUDE_FILES)} files)")
