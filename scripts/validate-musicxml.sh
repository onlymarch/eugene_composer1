#!/usr/bin/env bash
# 표준 테스트 악보를 내보내고 MusicXML 4.1 공식 XSD로 검증한다.
# 필요: xmllint (libxml2-utils), 네트워크 (스키마를 W3C musicxml 저장소에서 받음)
set -euo pipefail
work="${1:-$(mktemp -d)}"
mkdir -p "$work/schema"
base=https://raw.githubusercontent.com/w3c/musicxml/gh-pages/schema
for f in musicxml.xsd xml.xsd xlink.xsd; do
  [ -f "$work/schema/$f" ] || curl -fsSL -o "$work/schema/$f" "$base/$f"
done
sed -i 's#http://www.musicxml.org/xsd/xml.xsd#xml.xsd#; s#http://www.musicxml.org/xsd/xlink.xsd#xlink.xsd#' "$work/schema/musicxml.xsd"
pnpm dlx tsx scripts/export-test-scores.ts "$work/out" >/dev/null
fail=0
for f in "$work"/out/*.musicxml; do
  xmllint --noout --nonet --schema "$work/schema/musicxml.xsd" "$f" || fail=1
done
exit $fail
