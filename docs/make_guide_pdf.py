from PIL import Image, ImageDraw, ImageFont
import os

W, H = 1240, 1754
BG=(255,255,255); INK=(26,30,44); MUTED=(108,116,134); ACCENT=(79,124,255)
CARD=(245,247,252); DARK=(18,20,30); LINE=(228,232,240)

F=dict(
  h1=ImageFont.truetype('C:/Windows/Fonts/msyhbd.ttc',46),
  h2=ImageFont.truetype('C:/Windows/Fonts/msyhbd.ttc',28),
  h3=ImageFont.truetype('C:/Windows/Fonts/msyhbd.ttc',21),
  body=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',20),
  small=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',17),
  tiny=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',15),
  mono=ImageFont.truetype('C:/Windows/Fonts/consola.ttf',15),
  cover=ImageFont.truetype('C:/Windows/Fonts/msyhbd.ttc',60),
)

def newpage(): 
    p=Image.new('RGBA',(W,H),BG); return p, ImageDraw.Draw(p)

def wrap(d,text,font,x,y,maxw,lh,fill=INK):
    line=''
    for ch in text:
        if d.textlength(line+ch,font=font)>maxw:
            d.text((x,y),line,font=font,fill=fill); y+=lh; line=ch
        else: line+=ch
    if line: d.text((x,y),line,font=font,fill=fill); y+=lh
    return y

def header(d,kicker,title,n,total=10):
    d.rectangle([0,0,W,8],fill=ACCENT)
    d.text((80,86),kicker,font=F['small'],fill=ACCENT)
    d.text((80,116),title,font=F['h1'],fill=INK)
    d.line([80,196,W-80,196],fill=LINE,width=2)
    d.text((W-80,H-52),f'{n} / {total}',font=F['small'],fill=MUTED,anchor='ra')

def card(d,box,fill=CARD,outline=None):
    d.rounded_rectangle(box,radius=18,fill=fill,outline=outline or fill)

def fit(path,maxw,maxh):
    im=Image.open(path).convert('RGBA'); r=min(maxw/im.width,maxh/im.height)
    return im.resize((int(im.width*r),int(im.height*r)),Image.LANCZOS)

def tile(canvas,path,size,cx,cy,bg=DARK,pad=10):
    d=ImageDraw.Draw(canvas)
    d.rounded_rectangle([cx-size//2,cy-size//2,cx+size//2,cy+size//2],radius=26,fill=bg)
    im=fit(path,size-2*pad,size-2*pad)
    canvas.alpha_composite(im,(cx-im.width//2,cy-im.height//2))

STATES=[('artifacts/st-idle.png','空闲','无光带，安静待命'),
        ('artifacts/st-blue.png','运行中','蓝色轮廓光带'),
        ('artifacts/amber-band.png','等待你确认','琥珀色光带常亮'),
        ('artifacts/verify-red.png','完成提醒','红发光 → 红点')]

pages=[]

# 1 cover
p,d=newpage()
d.rectangle([0,0,W,10],fill=ACCENT)
# cover art from install-flow PDF (same asset)
banner=fit('docs/img/install-cover-ai-a.jpg',W-120,640)
mask=Image.new('L',banner.size,0)
ImageDraw.Draw(mask).rounded_rectangle([0,0,banner.size[0]-1,banner.size[1]-1],radius=26,fill=255)
p.paste(banner,(60,96),mask)
d.text((W//2,790),'DSH HUD',font=F['small'],fill=ACCENT,anchor='ma')
d.text((W//2,838),'使用引导与功能详解',font=F['cover'],fill=INK,anchor='ma')
d.text((W//2,928),'Windows 桌面常驻胶囊 · 0.9.3 · 2026-12-09',font=F['body'],fill=MUTED,anchor='ma')
y=1000
for t in ['一个鲸鱼胶囊停在桌面，点开就是完整 DSH Web UI，不用切浏览器。',
          '运行中蓝带、等你审批琥珀带、完成红点 —— 状态一眼可见。',
          '命令面板里 6 条内置宏与自定义宏，选中直接插进输入框。',
          '胶囊右缘数字：蓝=运行中、琥珀=待确认的会话数，0 时隐藏。',
          '命令面板「更新公告」：升级后直接看本次改了什么，离线可读。']:
    y=wrap(d,t,F['body'],150,y,W-300,34)+10
# state strip
xs=[W//2-270,W//2-90,W//2+90,W//2+270]
for (path,_,_),x in zip(STATES,xs):
    tile(p,path,110,x,1352,bg=(26,28,40),pad=8)
d.line([150,H-150,W-150,H-150],fill=LINE,width=2)
d.text((W//2,H-108),'GitHub: suianest / dsh-hud   ·   npm: suianest / dsh-hud-capsule',font=F['small'],fill=MUTED,anchor='ma')
pages.append(p)


# 2 why
p,d=newpage(); header(d,'00 初心','为什么做一个「挂在屏幕上的 DSH」',2)
y=226
y=wrap(d,'开发它的原因很简单：便利。看视频、玩游戏、写方案的时候，想开 DSH 或审批任务，不该先退出全屏、再去点任务栏。胶囊可以拖到屏幕上方任意位置，随手点开就是完整 DSH，做完事再点一下收回去。',F['body'],80,y,W-160,32)+26
for t,sx in [('任何位置','64×64 的鲸鱼胶囊，拖到任意角落；不占任务栏、不抢焦点。'),
             ('不打断当前窗口','点开是 520×720 面板，内嵌完整 DSH；Esc 或 × 收起。'),
             ('随手开始 / 审批','命令面板发起任务、宏一键插入；有审批时亮琥珀带。')]:
    card(d,[80,y,620,y+118])
    d.text((104,y+16),t,font=F['h2'],fill=INK)
    wrap(d,sx,F['small'],104,y+60,620-104-24,26,MUTED)
    y+=140
ww=520; cw2=(ww-10)//2; ch2=184
def scene(path,x,y,w,h):
    im=Image.open(path).convert('RGBA').resize((w,h),Image.LANCZOS)
    p.alpha_composite(im,(x,y))
    d.rounded_rectangle([x,y,x+w-1,y+h-1],radius=14,outline=(226,230,240),width=2)
for i,path in enumerate(['screenshots/scene-game.png','screenshots/scene-video.png','screenshots/scene-work.png','screenshots/scene-capsule.png']):
    x=W-80-ww+(i%2)*(cw2+10); yy2=300+(i//2)*(ch2+10)
    scene(path,x,yy2,cw2,ch2)
d.text((W-80-ww,300+2*(ch2+10)+8),'真实场景：游戏（无边框） / 直播 / 工作桌面 / 胶囊特写',font=F['tiny'],fill=MUTED)
yb=max(y+10,300+2*(ch2+10)+46)
card(d,[80,yb,W-80,yb+190])
d.text((116,yb+20),'典型使用时刻',font=F['h2'],fill=INK)
yy=yb+74
for t in ['看视频 / 直播：胶囊挂角落，想看进度或发起任务随时点开，不用切窗口',
          '玩游戏（无边框或窗口化全屏）：胶囊浮在画面之上，审批弹出来点一下就继续',
          '写方案 / 查资料：面板当侧边副屏，宏一键把常用提问插进输入框',
          '开会 / 演示：收成一颗胶囊不打扰他人，需要时一秒展开']:
    d.ellipse([120,yy+9,127,yy+16],fill=ACCENT)
    yy=wrap(d,t,F['small'],142,yy,W-260,26,INK)+8
d.text((116,yy+6),'说明：独占全屏（部分游戏）属系统限制，任何置顶窗口都无法覆盖，请切「无边框 / 窗口化全屏」。',font=F['tiny'],fill=MUTED)
yt=yy+56
card(d,[80,yt,W-80,yt+250])
d.text((116,yt+20),'几个刻意的设计取舍',font=F['h2'],fill=INK)
yy2=yt+78
for t in ['64×64：小到不挡内容，又能一眼看见状态光带',
          '520×720：接近手机比例，聊天与输入框都在一屏内',
          '无边框 + 4×4 圆角：和桌面壁纸自然融合，不抢视线',
          '置顶但不抢焦点：展开时不会把你正在玩的游戏切出去']:
    d.ellipse([120,yy2+9,127,yy2+16],fill=ACCENT)
    yy2=wrap(d,t,F['small'],142,yy2,W-260,26,INK)+10
pages.append(p)

# 3 what + install
p,d=newpage(); header(d,'01 认识它','它是什么，怎么装上',3)
y=226
y=wrap(d,'DSH HUD 是独立的小桌面应用（Electron），内嵌完整 DSH Web UI。胶囊常驻桌面，点一下展开 520×720 面板；面板也能一键切回「打开 DSH 桌面窗口」。',F['body'],80,y,W-160,32)+22
shot=fit('screenshots/panel.png',430,590); p.alpha_composite(shot,(80,y))
rx=80+shot.width+44
d.text((rx,y+4),'三条安装路线',font=F['h2'],fill=INK)
yy=y+58
for k,t,s in [('A','便携版','Release 下载 zip，解压后双击「DSH HUD.lnk」'),
              ('B','DSH 插件 · npm','pnpm add dsh-hud-capsule，插件自动下载应用包'),
              ('C','DSH 插件 · GitHub','pnpm add github:suianest/dsh-hud（需 git）')]:
    card(d,[rx,yy,W-80,yy+112])
    d.ellipse([rx+18,yy+22,rx+58,yy+62],fill=ACCENT)
    d.text((rx+38,yy+42),k,font=F['h3'],fill=(255,255,255),anchor='mm')
    d.text((rx+72,yy+16),t,font=F['h3'],fill=INK)
    wrap(d,s,F['small'],rx+72,yy+54,W-80-rx-96,26,MUTED)
    yy+=130
yb=y+shot.height+30
card(d,[80,yb,W-80,yb+248])
d.text((116,yb+24),'首次启动会做什么',font=F['h2'],fill=INK)
yy=yb+80
for t in ['写登录自启项 Startup\\dsh-hud.lnk，并生成桌面/开始菜单快捷方式',
          '向 DSH 写入 discovery.json（含一次性 token），面板自动连上没有就重试',
          '应用包缺失时由插件自动下载（约 151 MB，可设 DSH_HUD_NO_AUTO_INSTALL=1 关闭）']:
    d.ellipse([120,yy+9,127,yy+16],fill=ACCENT)
    yy=wrap(d,t,F['small'],142,yy,W-260,26,INK)+10
# project contacts
cc_top=yb+248+36
card(d,[80,cc_top,W-80,cc_top+250])
d.text((116,cc_top+22),'找到项目',font=F['h2'],fill=INK)
rows=[('GitHub 账号','suianest   （仓库 github.com/suianest/dsh-hud）'),
      ('npm 账号','suianest   （包 npmjs.com/package/dsh-hud-capsule）'),
      ('问题反馈','github.com/suianest/dsh-hud/issues'),
      ('联系作者','3526392359@qq.com（npm maintainer 邮箱）')]
yy=cc_top+78
for k,v in rows:
    d.text((124,yy),k,font=F['h3'],fill=ACCENT)
    d.text((300,yy),v,font=F['small'],fill=INK)
    yy+=42
pages.append(p)

# 3 states
p,d=newpage(); header(d,'02 胶囊','四种状态，一眼看懂',4)
cw,ch=520,360
for i,(path,title,sub) in enumerate(STATES):
    x=80+(i%2)*(cw+40); y=228+(i//2)*(ch+28)
    card(d,[x,y,x+cw,y+ch])
    tile(p,path,210,x+cw//2,y+116)
    d.text((x+cw//2,y+258),title,font=F['h2'],fill=INK,anchor='ma')
    d.text((x+cw//2,y+304),sub,font=F['small'],fill=MUTED,anchor='ma')
y=228+2*(ch+28)+4
card(d,[80,y,W-80,y+150])
d.text((116,y+20),'优先级',font=F['h3'],fill=INK)
wrap(d,'红色完成 > 琥珀待确认 > 蓝色运行。蓝色只表示「有 agent 正在干活」，空闲时本来就不该亮；琥珀带会一直亮到你点掉审批或回答问题；红点保留到你点击胶囊或切回 DSH。',F['small'],116,y+58,W-232,26,MUTED)
wrap(d,'0.9.3 起胶囊右缘还有数字角标：蓝色=运行中会话数（>1 才显示），琥珀=待确认数（>0 即显示），与色带并存。',F['small'],116,y+58+54,W-232,26,MUTED)
pages.append(p)

# 4 palette + macro
p,d=newpage(); header(d,'03 命令面板','一个键，所有操作',5)
pal=fit('artifacts/r9-palette.png',430,700); p.alpha_composite(pal,(80,226))
mac=fit('artifacts/overlay-after.png',430,700); p.alpha_composite(mac,(W-80-430,226))
d.text((80,226+pal.height+18),'Ctrl + K 或点右上角命令按钮打开',font=F['h3'],fill=INK)
d.text((W-80-430,226+mac.height+18),'「宏 · 管理…」',font=F['h3'],fill=INK)
y=226+max(pal.height,mac.height)+72
for t in ['打开 DSH 桌面窗口 / 浮窗、Token 补充、检查更新（下载仅 0.5 MB 的 app.asar）',
          '宏 · 管理：自定义宏写 <userData>\\macros.json，内置宏只读；「新建」保存、「删除」移除选中项',
          '6 条内置宏：审查改动、解释报错、总结对话、写提交信息、补测试、写周报',
          '选中任意宏 → 正文直接插入 DSH 输入框，不需要再粘贴',
          '「更新公告 · vX」：只读卡片（版本/日期/要点/GitHub 链接/复制全文），离线可读']:
    d.ellipse([84,y+9,91,y+16],fill=ACCENT)
    y=wrap(d,t,F['small'],106,y,W-200,26,INK)+10
pages.append(p)

# 5 balance + update
p,d=newpage(); header(d,'04 余额与更新','不离开桌面就知道状态',6)
card(d,[80,226,W-80,540]); d.text((116,252),'余额（实时）',font=F['h2'],fill=INK)
y=318
for t in ['点面板里的「余额」立即请求 api.deepseek.com/user/balance',
          '密钥顺序：DEEPSEEK_API_KEY → %LOCALAPPDATA%\\dsh-hud\\config.json → DSH 凭据库',
          '显示总余额与「赠送 / 充值」明细；后台每 60 秒刷新一次做缓存',
          '读不到数据时显示「余额（更新失败）」，不会显示旧数字']:
    y=wrap(d,t,F['small'],116,y,W-260,26,INK)+10
card(d,[80,570,W-80,900]); d.text((116,596),'应用内更新',font=F['h2'],fill=INK)
y=662
for t in ['「检查更新」→ 读 manifest.json → 只下载 app.asar（约 0.5 MB）',
          'helper 换包并自动重启，不需要重新下载整包',
          '清单 15 秒超时、下载 120 秒超时、sha256 与大小双校验',
          '失败会保留 .bak，旧版本仍可启动',
                    '发现新版本时，对话框直接列出新版本的更新要点（manifest.notes）']:
    y=wrap(d,t,F['small'],116,y,W-260,26,INK)+10
d.text((80,940),'如何确认自己在哪一版',font=F['h2'],fill=INK)
y=1000
for t in ['应用版本：面板右上「更多」→ 检查更新，或看 <udd>\\hud.log 启动行',
          '插件版本：命令面板「插件有新版本」提示，或 pnpm list dsh-hud-capsule']:
    y=wrap(d,t,F['small'],116,y,W-260,26,MUTED)+10
pages.append(p)

# 6 approval
p,d=newpage(); header(d,'05 审批提醒','为什么它知道你在等确认',7)
for i,(path,title,sub) in enumerate([STATES[1],STATES[2],STATES[3]]):
    cx=W//2+(i-1)*330; cy=420
    tile(p,path,190,cx,cy)
    d.text((cx,cy+130),title,font=F['h3'],fill=INK,anchor='ma')
    d.text((cx,cy+166),sub,font=F['tiny'],fill=MUTED,anchor='ma')
d.text((80,660),'0.9.3 起胶囊右缘还有数字角标：蓝=运行中会话数（>1 显示），琥珀=待确认数（>0 显示）。',font=F['small'],fill=MUTED)
y=720
d.text((80,y),'两条通路，互为兜底',font=F['h2'],fill=INK); y+=62
rows=[('事件通道','同会话 approval/asked、ask_user_question 立即生效（毫秒级）'),
      ('磁盘快照','每 2 秒扫描最近会话 zstd 事件流，覆盖其他工作区/子 agent（秒级）'),
      ('合并规则','按审批 id / 调用 id 去重；turn/start、turn/end 兜底清空'),
      ('等待结束','允许/拒绝或回答后熄灭，回落到蓝带或空闲')]
for k,v in rows:
    d.text((80,y),k,font=F['h3'],fill=ACCENT)
    y=wrap(d,v,F['small'],240,y,W-320,26,INK)+18
card(d,[80,y+6,W-80,y+190])
d.text((116,y+28),'小提示',font=F['h3'],fill=INK)
yy=y+72
for t in ['审批卡住时那条任务不会继续跑 —— 这正是琥珀带要一直亮的原因。',
          '关掉提醒：DSH_HUD_NO_APPROVAL=1（事件）或 DSH_HUD_NO_APPROVAL_SNAPSHOT=1（快照）。']:
    yy=wrap(d,t,F['small'],116,yy,W-260,26,MUTED)+10

# real approval card
shot = fit('artifacts/guide-approval-card.png', 640, 330)
card(d, [80, 1150, W-80, 1150+shot.height+118])
d.text((116, 1176), '实际效果（HUD 面板内）', font=F['h3'], fill=INK)
p.alpha_composite(shot, ((W-shot.width)//2, 1220))
pages.append(p)


# 8 cheatsheet
p,d=newpage(); header(d,'07 操作速查','常用动作，一页看完',8)
rows=[('展开 / 收起面板','点胶囊；或点面板右上 ×；或 Esc','520×720 ↔ 一颗胶囊'),
      ('打开命令面板','Ctrl + K，或点面板右上角的命令按钮','搜索命令、宏、余额、检查更新'),
      ('执行一条宏','命令面板里选中任意宏','正文直接插入 DSH 输入框，无需粘贴'),
      ('增删自定义宏','命令面板 →「宏 · 管理…」','新建保存 / 删除选中；写 <userData>\\macros.json'),
      ('查实时余额','命令面板 →「余额」','请求 api.deepseek.com，显示总额与赠送/充值明细'),
      ('检查更新','命令面板 →「检查更新」','只下载约 0.5 MB 的 app.asar 并自动重启；发现新版本时对话框列出更新要点'),
      ('看会话数量','胶囊右缘中部的数字','蓝=运行中（>1 才显示），琥珀=待确认；0 时隐藏'),
      ('查看更新公告','命令面板 →「更新公告 · vX」','只读卡片：版本/日期/要点/GitHub 链接/复制全文'),
      ('选中即问（两步）','任意应用里 Ctrl+C 复制，再按 Ctrl+Alt+Q','面板打开并预填「请解释下面这段内容…」'),
      ('移动到别处','按住胶囊拖动','任意屏幕位置'),
      ('清掉完成红点','点胶囊，或切回 DSH 窗口','红点消失，面板展开'),
      ('临时关掉提醒','见第 10 页环境变量','按需关闭蓝带 / 琥珀带 / 红点')]
y=226
card(d,[80,y,W-80,y+54],fill=(235,240,252))
d.text((104,y+16),'动作',font=F['h3'],fill=INK)
d.text((400,y+16),'怎么做',font=F['h3'],fill=INK)
d.text((860,y+16),'结果',font=F['h3'],fill=INK)
y+=62
for a,b,c in rows:
    d.text((104,y+6),a,font=F['small'],fill=ACCENT)
    yy=wrap(d,b,F['small'],400,y+6,430,24,INK)
    y2=wrap(d,c,F['small'],860,y+6,W-80-860-16,24,MUTED)
    h=max(56,yy-y+16,y2-y+16); d.line([80,y+h,W-80,y+h],fill=LINE,width=1); y+=h+10
yt=y+26
card(d,[80,yt,W-80,yt+230])
d.text((116,yt+20),'看光带就知道该做什么',font=F['h2'],fill=INK)
yy=yt+78
for t in ['蓝色彗星弧：有任务在跑，不需要你操作',
          '琥珀色光带：有任务卡在等你审批，点开面板处理',
          '红色发光 → 红点：有回合完成了，点开看看结果',
          '三种都没有：空闲，胶囊安静待命']:
    d.ellipse([120,yy+9,127,yy+16],fill=ACCENT)
    yy=wrap(d,t,F['small'],142,yy,W-260,26,INK)+10
pages.append(p)

# 9 privacy
p,d=newpage(); header(d,'08 安全与隐私','数据留在本机，能关的都给了开关',9)
y=226
blocks=[('本机数据',['discovery.json（含一次性 token）只在 %LOCALAPPDATA%\\dsh-hud，仅监听 127.0.0.1',
                    '宏、余额缓存、通知状态同为本地文件，删除即回到初始状态',
                    '日志：<安装目录>\\udd\\hud.log、%TEMP%\\dsh-hud-plugin-diag.log']),
        ('网络请求',['DSH Web UI 走本机回环，不出机器',
                    '余额：仅点击时请求 api.deepseek.com/user/balance（可关）',
                    '更新：检查 manifest 与下载 app.asar，来源 github.com/suianest/dsh-hud',
                    '插件版本：registry.npmjs.org（6 小时一次，可关）']),
        ('都有关闭开关',['DSH_HUD_NO_APPROVAL=1 / DSH_HUD_NO_APPROVAL_SNAPSHOT=1：关审批提醒与快照',
                    'DSH_HUD_NO_STATUS=1 / DSH_HUD_NO_NOTIFY=1：关蓝带 / 关完成红点',
                    'DSH_HUD_NO_PLUGIN_UPDATE=1：关插件升级提示',
                    'DSH_HUD_ALLOW_ANON_DISCOVERY=1：仅排障用，允许无 token 的 discovery'])]
for title,items in blocks:
    card(d,[80,y,W-80,y+40+len(items)*40])
    d.text((112,y+14),title,font=F['h2'],fill=INK)
    yy=y+62
    for it in items:
        d.ellipse([116,yy+9,123,yy+16],fill=ACCENT)
        yy=wrap(d,it,F['small'],138,yy,W-260,26,MUTED)+8
    y+=40+len(items)*40+26
yt=y+6
card(d,[80,yt,W-80,yt+210])
d.text((116,yt+20),'它不做什么',font=F['h2'],fill=INK)
yy=yt+78
for t in ['不截屏、不读键盘、不监听你其他的窗口',
          '不修改 DSH 程序本身，只通过插件事件与本地文件协作',
          '不把会话内容写到第三方服务；余额请求只发送 API Key',
          '卸载：删自启项与快捷方式 → 删除安装目录 → pnpm remove dsh-hud-capsule']:
    d.ellipse([120,yy+9,127,yy+16],fill=ACCENT)
    yy=wrap(d,t,F['small'],142,yy,W-260,26,INK)+10
pages.append(p)

# 10 env + faq
p,d=newpage(); header(d,'09 设置与排障','环境变量、FAQ、卸载',10)
envs=[('DSH_HUD_NO_APPROVAL','关闭审批/提问提醒'),
      ('DSH_HUD_NO_APPROVAL_SNAPSHOT','关闭磁盘快照兜底'),
      ('DSH_HUD_SNAP_INTERVAL_MS','快照轮询间隔，默认 2000'),
      ('DSH_HUD_NO_STATUS','关闭蓝带'),
      ('DSH_HUD_NO_NOTIFY','关闭完成红点'),
      ('DSH_HUD_NO_PLUGIN_UPDATE','关闭插件升级提示'),
      ('DSH_HUD_STATUS_DEBUG','打印 agent/status 原始 payload'),
      ('DSH_HUD_ALLOW_ANON_DISCOVERY','允许无 token 的 discovery（排障）')]
y=226
for k,v in envs:
    d.text((80,y),k,font=F['mono'],fill=ACCENT)
    wrap(d,v,F['tiny'],470,y-2,W-470-80,24,INK)
    y+=56
d.line([80,y+8,W-80,y+8],fill=LINE,width=2)
y+=48
d.text((80,y),'常见问题',font=F['h2'],fill=INK); y+=58
faq=[('面板空白 / 一直转圈','看 <udd>\\hud.log 的 web load failed，多为 token 失效；插件 15 秒内重写 discovery 并自动重连。'),
     ('点「检查更新」没反应','多为网络；看 <udd>\\updater.log，或换镜像后在 DSH 里更新插件。'),
     ('开机没自启','检查 Startup\\dsh-hud.lnk 是否被安全软件拦截，插件日志有 autostart installed / shortcut failed。'),
     ('琥珀带一直亮着','说明还有审批没处理；点「允许一次/拒绝」后会自动熄灭。')]
for q,a in faq:
    d.text((80,y),'Q  '+q,font=F['h3'],fill=INK)
    y=wrap(d,a,F['small'],80,y+32,W-160,25,MUTED)+16
d.line([80,H-190,W-80,H-190],fill=LINE,width=2)
y=H-150
d.text((80,y),'卸载：删除 Startup\\dsh-hud.lnk 与快捷方式 → 删除安装目录 → pnpm remove dsh-hud-capsule',font=F['tiny'],fill=MUTED)
pages.append(p)

out='docs/dsh-hud-guide.pdf'
d.text((80,1140),'项目地址',font=F['h3'],fill=INK)
d.text((80,1176),'GitHub  suianest / dsh-hud        npm  suianest / dsh-hud-capsule',font=F['small'],fill=MUTED)
d.text((80,1202),'Issues  github.com/suianest/dsh-hud/issues        联系  3526392359@qq.com',font=F['small'],fill=MUTED)

pages[0].convert('RGB').save(out,save_all=True,append_images=[x.convert('RGB') for x in pages[1:]],resolution=150)
for i,pg in enumerate(pages,1): pg.convert('RGB').save(f'docs/img/guide-p{i}.png')
print('saved',out,os.path.getsize(out),'pages',len(pages))
