"""Make the iPad portrait layout from the iPad and desktop (Option B) design:
same components and sizes, one column, results and chart on top, inputs below."""
import re, sys
src, out = sys.argv[1], sys.argv[2]
s = open(src).read()
def rep(a, b, n=1):
    global s
    assert s.count(a) == n, (a[:70], s.count(a)); s = s.replace(a, b)
rep('<div class="thm {{themeClass}}" style="width:1180px;height:820px;', '<div class="thm {{themeClass}}" style="width:820px;height:1180px;')
rep('display:grid;grid-template-columns:440px minmax(0,1fr);gap:28px;align-items:start">',
    'display:grid;grid-template-columns:minmax(0,1fr);gap:20px;align-items:start;max-width:760px;margin:0 auto;width:100%;box-sizing:border-box">')
rep('<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px">', '<div style="display:grid;grid-template-columns:minmax(0,1fr);gap:16px;max-width:560px;width:100%;margin:0 auto">')
# tab bar labels sit a little lower above the home indicator (the app trims the bottom spacing to match)
s = s.replace('height:60px;border:0', 'height:72px;border:0')
# the second column (status, numbers, chart) comes first
i = s.index('max-width:760px;margin:0 auto;width:100%;box-sizing:border-box">')
j = s.index('<div style="display:flex;flex-direction:column;gap:14px">', i)            # first column
k = s.index('<div style="display:flex;flex-direction:column;gap:14px">', j + 10)       # second column
s = s[:k] + '<div style="display:flex;flex-direction:column;gap:14px;order:-1">' + s[k + len('<div style="display:flex;flex-direction:column;gap:14px">'):]
s = re.sub(r'<title>(.*?)</title>', r'<title>\1 — iPad portrait</title>', s, count=1)
s = s.replace('"$preview":{"width":1180,"height":820}', '"$preview":{"width":820,"height":1180}')
open(out, 'w').write(s)
print('wrote', out)
