"""Rasterize ReeKnee's own geometric leaf mark. Requires Pillow, no network."""
from pathlib import Path
from PIL import Image, ImageDraw
OUT=Path(__file__).resolve().parents[1]/'assets'
TEAL='#205E51'; LIME='#D7E7AE'
def cubic(a,b,c,d,n=100):
 return [((1-t)**3*a[0]+3*(1-t)**2*t*b[0]+3*(1-t)*t*t*c[0]+t**3*d[0],(1-t)**3*a[1]+3*(1-t)**2*t*b[1]+3*(1-t)*t*t*c[1]+t**3*d[1]) for t in [i/n for i in range(n+1)]]
leaf=cubic((338,646),(214,399),(463,286),(724,260))+cubic((724,260),(758,544),(609,759),(338,646))
stem=cubic((280,770),(360,619),(462,495),(628,387))
def render(name,size,bg,fg,scale=1,stem_color=None):
 image=Image.new('RGBA',(2048,2048),bg); draw=ImageDraw.Draw(image)
 def coords(points):return [((x-512)*scale*2+1024,(y-512)*scale*2+1024) for x,y in points]
 draw.polygon(coords(leaf),fill=fg)
 draw.line(coords(stem),fill=stem_color or fg,width=int(32*scale*2),joint='curve')
 for p in stem:
  x,y=coords([p])[0];r=16*scale*2;draw.ellipse((x-r,y-r,x+r,y+r),fill=stem_color or fg)
 image.resize((size,size),Image.Resampling.LANCZOS).save(OUT/name)
render('icon.png',1024,TEAL,LIME,1.2,TEAL)
render('adaptive-icon.png',1024,(0,0,0,0),LIME,.9,TEAL)
render('splash.png',512,(0,0,0,0),TEAL,1,'#F7F8F2')
render('notification.png',96,(0,0,0,0),'#FFFFFF',1)
render('favicon.png',64,TEAL,LIME,1.2,TEAL)
(OUT/'mark.svg').write_text('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><path fill="#D7E7AE" d="M338 646C214 399 463 286 724 260C758 544 609 759 338 646Z"/><path d="M280 770C360 619 462 495 628 387" fill="none" stroke="#205E51" stroke-width="32" stroke-linecap="round"/></svg>\n')
