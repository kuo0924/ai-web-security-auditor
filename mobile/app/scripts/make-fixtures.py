"""產生實機測試素材（e2e/fixtures）。拍攝日期都在 2037 年：在 App 裡一定排最前面，
測試腳本也靠「2037」認出這是測試檔，不會誤刪真的照片。需要 Pillow 和 ffmpeg。
用法：python3 scripts/make-fixtures.py"""
import os, random, subprocess
from PIL import Image, ImageDraw, ImageFilter

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'e2e', 'fixtures')
os.makedirs(OUT, exist_ok=True)

def scene(seed, w=1200, h=1600, shift=0, light=0):
    r = random.Random(seed)
    a, b = [tuple(r.randrange(30, 220) for _ in range(3)) for _ in range(2)]
    im = Image.new('RGB', (w, h)); d = ImageDraw.Draw(im)
    for y in range(h):
        d.line([(0, y), (w, y)], fill=tuple(min(255, int(a[i] + (b[i] - a[i]) * y / h) + light) for i in range(3)))
    for _ in range(7):
        x, y, s = r.randrange(w), r.randrange(h), r.randrange(150, 480)
        c = tuple(min(255, r.randrange(256) + light) for _ in range(3))
        (d.ellipse if r.random() < .5 else d.rectangle)([x - s // 2 + shift, y - s // 2, x + s // 2 + shift, y + s // 2], fill=c)
    return im.filter(ImageFilter.GaussianBlur(1))

def dms(v):
    d = int(v); m = int((v - d) * 60); return (float(d), float(m), round((v - d - m / 60) * 3600, 2))

def save(name, im, when, gps=None):
    ex = Image.Exif()
    sub = ex.get_ifd(0x8769)
    # 一定要寫時區（OffsetTimeOriginal）：沒有的話 Android 可能不採用拍攝時間
    sub[0x9003] = when; sub[0x9004] = when; sub[0x9011] = '+08:00'; sub[0x9012] = '+08:00'
    ex[0x0132] = when
    if gps:
        g = ex.get_ifd(0x8825)
        g[1], g[2], g[3], g[4] = 'N', dms(gps[0]), 'E', dms(gps[1])
    im.save(os.path.join(OUT, name), quality=82, exif=ex)

save('onceover-1.jpg', scene(1), '2037:01:20 12:00:00', gps=(25.0330, 121.5654))  # 台北 101 附近
for i in range(2, 5):
    # 第 3 張會被上鎖再搬回，要有 GPS 才能確認拍攝地點沒有掉
    save(f'onceover-{i}.jpg', scene(i * 11), f'2037:01:{21 - i} 12:00:00', gps=(22.6273, 120.3014) if i == 3 else None)
for k in range(3):  # 三連拍：同一場景、相差 5 秒
    save(f'onceover-burst-{k + 1}.jpg', scene(77, shift=k * 5, light=k * 3), f'2037:01:15 12:00:{10 - k * 5:02d}')
save('onceover-5.jpg', scene(505), '2037:01:14 12:00:00')
subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24:d=20', '-f', 'lavfi', '-i', 'sine=f=440:d=20',
                '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-b:v', '350k', '-c:a', 'aac', '-b:a', '48k', '-shortest',
                '-metadata', 'creation_time=2037-01-16T04:00:00Z', os.path.join(OUT, 'onceover-video.mp4')], check=True)
print('\n'.join(f'{f} {os.path.getsize(os.path.join(OUT, f)) // 1024} KB' for f in sorted(os.listdir(OUT))))
