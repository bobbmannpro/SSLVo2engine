import re,pathlib
r=pathlib.Path(__file__).parent
rd=lambda p:(r/p).read_text()
safe=lambda s:s.replace('</script','<\\/script')
html=f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#0f1720"><title>SSL VO2 Lab</title><link rel="manifest" href="/manifest.json"><meta name="mobile-web-app-capable" content="yes">
<style>{rd("src/style.css")}</style></head><body><div id="app"></div>
<script>{safe(rd("node_modules/chart.js/dist/chart.umd.min.js"))}</script>
<script>{safe(rd("node_modules/xlsx/dist/xlsx.full.min.js"))}</script>
<script>{safe(rd("node_modules/qrcode-generator/qrcode.js"))}</script>
<script>{safe(rd("src/analysis.js"))}</script>
<script>{safe(rd("src/app.js"))}</script></body></html>'''
(r/"dist").mkdir(exist_ok=True); (r/"dist/index.html").write_text(html)
print(len(html)//1024,"KB")
