"""把實機測試的截圖拼成縮圖總覽（sheet-N.jpg），並用 base64 印進執行紀錄，方便只看得到紀錄的人還原。"""
import base64, glob, os, sys
from PIL import Image, ImageDraw
d = sys.argv[1]
shots = sorted(glob.glob(os.path.join(d, '[0-9]*.png')))
W, H, N = 360, 800, 5
for i in range(0, len(shots), N):
    part = shots[i:i + N]
    sheet = Image.new('RGB', (W * len(part), H + 24), 'white')
    for k, f in enumerate(part):
        im = Image.open(f).convert('RGB'); im.thumbnail((W - 6, H))
        sheet.paste(im, (k * W + 3, 24))
        name = os.path.basename(f)[:-4].encode('ascii', 'ignore').decode()
        ImageDraw.Draw(sheet).text((k * W + 6, 6), name, fill='black')
    out = os.path.join(d, f'sheet-{i // N + 1}.jpg'); sheet.save(out, quality=72)
    b = base64.b64encode(open(out, 'rb').read()).decode()
    print(f'@@BEGIN sheet-{i // N + 1}.jpg')
    for j in range(0, len(b), 4000): print('@@' + b[j:j + 4000])
    print('@@END')
