import re,pathlib
r=pathlib.Path(__file__).parent
rd=lambda p:(r/p).read_text(encoding='utf-8')
safe=lambda s:s.replace('</script','<\\/script')
# Libraries come from node_modules (npm install). Without it, reuse the copies already inside the last build.
LIBS=['chart.js/dist/chart.umd.min.js','xlsx/dist/xlsx.full.min.js','qrcode-generator/qrcode.js']
if all((r/'node_modules'/l).exists() for l in LIBS): libs=[safe(rd('node_modules/'+l)) for l in LIBS]
else: libs=re.findall(r'<script>(.*?)</script>',rd('index.html'),re.S)[:3]; print('node_modules not found: kept the libraries from index.html')
html=f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#0f1720"><title>SSL VO2 Lab</title><link rel="manifest" href="/manifest.json"><meta name="mobile-web-app-capable" content="yes">
<style>{rd("src/style.css")}</style></head><body><div id="app"></div>
'''+'\n'.join(f'<script>{s}</script>' for s in libs+[safe(rd('src/'+f)) for f in ('analysis.js','rmr.js','app.js')])+'</body></html>'
(r/"dist").mkdir(exist_ok=True)
for f in ('dist/index.html','index.html','server/index.html'): (r/f).write_text(html,encoding='utf-8')   # all three copies stay the same
print(len(html)//1024,"KB")
