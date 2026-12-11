(() => {
  'use strict';
  const releases = {
    '1.2.7': [
      ['恢复麝香蛋龟独立品种', '麝香蛋龟与果核蛋龟分别展示，可搜索麝香龟、普通麝香龟等名称后选择建档。'],
      ['纠正果核蛋龟资料', '修正果核蛋龟的学名和配图，保留条纹泥龟等名称的搜索支持。已有档案保留，不自动更改原有品种。']
    ],
    '1.2.6': [
      ['修复新系统启动兼容问题', '采用系统要求的窗口启动机制，修复 iOS 27 上可能出现的启动闪退。保留原有档案、成长记录和待同步修改。']
    ],
    '1.2.5': [
      ['新增批量更新测量', '看板可集中修改单龟的背甲和克重，选择记录日期，保存后返回看板。批次和没有测量数据的档案不在此列表展示。'],
      ['输入定位更连贯', '点击输入框后及时定位，随键盘变化调整位置；切换字段和手动滑动更顺手。'],
      ['看板更简洁', '去掉档案更多按钮和搜索筛选区的多余背景框，保留清晰的输入和操作区域。'],
      ['失败重试更可靠', '完善团队同步、图片读取和保存失败时的反馈及输入保留，避免迟到结果干扰后来打开的页面。'],
      ['保留历史成长记录', '批量修改只更新测量与成长记录，补录过去日期时保留较新的当前测量数据。']
    ],
    '1.2.4': [
      ['档案列表滚动更稳定', '品种、龟池和排序筛选随列表正常滚动，不再悬浮遮挡档案。'],
      ['保存反馈更清楚', '改善保存失败提示，保留待同步修改，并加强删除档案时的核对。'],
      ['补录以前的成长记录', '更新档案时可选择记录日期，成长曲线按日期排列。补录旧记录后，当前体重仍显示日期最新的数据。'],
      ['批次损耗金额可以修改', '填写损耗数量后，账本会给出参考金额。你可以按实际情况修改，也可以记为 0 元。'],
      ['团队空间向普通用户开放', '登录后即可使用团队空间，集中查看团队的账本、护理和任务。'],
      ['评论和返回更顺手', '评论输入框随键盘移动，优化页面边缘侧滑返回。']
    ],
    '1.2.3': [
      ['上下滑动更稳定', '滑动看板、账本、龟集市等页面时，顶部和底部导航保持在原位。'],
      ['小屏手机也能看清', '调整看板筛选、账本金额、报表和账号表单的排版，减少文字截断。'],
      ['从图鉴添加常用品种', '新建档案和收购记账可在图鉴搜索品种。点「加入并使用」后会返回表单，已填写的内容会保留。'],
      ['常用操作更顺手', '加大商品和帖子详情里的关注、聊天按钮。档案筛选无结果时，可一键清除筛选。']
    ],
    '1.2.2': [
      ['管理感兴趣的品种', '龟集市可搜索添加和移除快捷品种，也可单独选择需要上新提醒的品种。'],
      ['关注品种上新提醒', '确认开启后接收所选品种的上新通知。点开可查看本次仍在售且可见的商品，提醒可随时关闭。'],
      ['中介联系更方便', '龟集市标明中介手续费和每笔最低费用，点击即可复制官方中介微信。'],
      ['本地备份更可靠', '本地空间不足时优先精简可重新加载的列表缓存，尽量保留档案和待同步记录。']
    ],
    '1.2.1': [
      ['新增中介服务申请', '可从龟集市商品详情申请中介服务，也可在双方已谈好后直接提交申请，提前查看预计服务费。'],
      ['自己的申请随时可查', '空间新增“我的中介申请”，保留申请号、商品信息和处理进度；尚未受理的申请可以撤回。'],
      ['处理进度更清楚', '管理员可查看、搜索和筛选全部申请，并填写用户可见的处理说明；申请人可在详情中查询更新。'],
      ['弱网提交更可靠', '完善重复提交保护、失败重试和账号间的数据隔离，减少回执丢失造成的重复申请。']
    ],
    '1.2.0': [
      ['查阅和分享档案更方便', '看板可以用星号遮盖购入价格。档案分享页优先展示乌龟照片和已填写的信息。'],
      ['集市和龟友圈浏览更顺手', '回到列表时可接着浏览之前的位置，页面刷新时可以继续查看已经载入的内容。'],
      ['编辑内容更容易接着写', '完善发帖和商品草稿，评价、反馈和回复在提交过程中会保留后来输入的文字。表单报错会提示对应字段。'],
      ['消息和返回体验更流畅', '优化聊天键盘、侧滑返回和消息预览，并更新龟友手账图标。']
    ],
    '1.1.9': [
      ['交流输入更顺手', '评论框增加原创笑脸入口，支持原创表情与键盘发送，空内容不会提交。'],
      ['常用页面更紧凑', '发帖增加字数和图片数量提示，优化主页、消息与空页面入口；商品品种每行展示四个。'],
      ['龟友圈更适合手机阅读', '调整帖子列表、图片和详情布局，压缩回复留白，点击回复可直接输入，失败时保留草稿。'],
      ['交流更容易接着聊', '列表显示最新回复摘要，互动消息可定位对应评论，被回复的龟友也能收到站内提醒。'],
      ['商品在售确认更方便', '商品发布后 7 天提醒确认，30 天未确认才下架；确认在售不会改变商品排序。'],
      ['弱网操作更可靠', '完善请求超时、异常返回和评论重试去重，优化搜索栏及登录输入体验。']
    ],
    '1.1.8': [
      ['咨询码查找商品', '在龟集市搜索框粘贴商品咨询码，或整段咨询内容，查找对应在售商品；同码商品会全部展示供核对。'],
      ['品种旁显示公母', '单只乌龟在品种旁显示“公”或“母”，未知性别和批次不增加性别标记。'],
      ['提醒跟随有效档案', '关联档案已删除的提醒不再显示，残留的成长提醒也可取消；普通未关联档案的养护提醒保留。']
    ],
    '1.1.7': [
      ['新增忘记密码', '在登录页点击“忘记密码？”，通过注册手机号接收短信验证码设置新密码，原有记录保留。'],
      ['养护记录更清晰', '喂食、换水、手动记录直接可达，历史按日期归组。点击每条记录右上角的“•••”，即可编辑或删除。'],
      ['提醒时间一目了然', '时间、重复周期和通知状态分开展示，调整与移除统一放在“更多”中。'],
      ['新增独立搜索页', '龟集市与龟友圈支持历史搜索和推荐品种，根据养龟、收藏、浏览与搜索记录提供推荐。'],
      ['常用页面更整齐', '优化看板、档案、账本、繁殖、消息和空间布局，龟友圈发帖入口更直接，关键信息更容易查看。'],
      ['查找与历史查看更顺手', '成长记录分批展示，全部历史可继续查看；集市无搜索结果时可清除筛选，品种导航与报表显示更清晰。']
    ],
    '1.1.6': [
      ['新增温度提醒', '在「日常养护 → 温度提醒」设置养龟地点、温度和温差，可选择当天或提前1～7天，在每天设定的时间提醒低温。'],
      ['提醒设置更清晰', '地点说明、搜索和提醒条件重新排版，填写和操作更方便。']
    ]
  };
  const key = 'turtlekeeper-release-notes-seen-version';
  let context, dialog, observer, queued = false, cancelled = false, memorySeen = '';
  let previousFocus;
  function hasPending() {
    if (!context || cancelled || !releases[context.version] || memorySeen === context.version) return false;
    try { return localStorage.getItem(key) !== context.version; } catch { return true; }
  }
  function removeDialog() {
    if (!dialog) return;
    document.removeEventListener('keydown', keyboard);
    dialog.remove(); dialog = null;
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
  }
  function stopWatching() {
    observer?.disconnect(); observer = null;
    document.removeEventListener('visibilitychange', reconsider);
  }
  function acknowledge() {
    memorySeen = context.version;
    try { localStorage.setItem(key, context.version); } catch { /* This runtime still remembers acknowledgment. */ }
    stopWatching(); removeDialog();
  }
  function cancel() { cancelled = true; stopWatching(); removeDialog(); }
  function keyboard(event) {
    if (!dialog) return;
    if (event.key === 'Escape') { event.preventDefault(); acknowledge(); return; }
    if (event.key !== 'Tab') return;
    const controls = dialog.querySelectorAll('button');
    const first = controls[0], last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  function blocked() {
    return document.hidden || context.blocked?.() || Boolean([...document.querySelectorAll('[aria-modal="true"], .modal-overlay, .trade-guide, .trade-intro')]
      .some(node => !dialog?.contains(node) && node !== dialog && node.getClientRects().length));
  }
  function show() {
    if (!hasPending()) { stopWatching(); return; }
    if (blocked()) { removeDialog(); return; }
    if (dialog?.isConnected) return;
    previousFocus = document.activeElement;
    window.dismissTradeIntro?.();
    dialog = document.createElement('div');
    dialog.className = 'release-notes-overlay';
    const panel = document.createElement('section');
    panel.className = 'release-notes-dialog';
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'releaseNotesTitle');
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'release-notes-close'; close.setAttribute('aria-label', '关闭更新说明'); close.textContent = '×'; close.onclick = acknowledge;
    const version = document.createElement('p'); version.className = 'release-notes-version'; version.textContent = '龟友手账 ' + context.version;
    const title = document.createElement('h2'); title.id = 'releaseNotesTitle'; title.textContent = '这次更新了什么';
    const list = document.createElement('ul');
    for (const [heading, description] of releases[context.version]) {
      const item = document.createElement('li'), h3 = document.createElement('h3'), p = document.createElement('p');
      h3.textContent = heading; p.textContent = description; item.append(h3, p); list.append(item);
    }
    const done = document.createElement('button'); done.type = 'button'; done.className = 'release-notes-done'; done.textContent = '我知道了'; done.onclick = acknowledge;
    panel.append(close, version, title, list, done); dialog.append(panel); document.body.append(dialog);
    document.addEventListener('keydown', keyboard); done.focus({ preventScroll: true });
  }
  function reconsider() {
    if (queued) return;
    queued = true; queueMicrotask(() => { queued = false; show(); });
  }
  function start(options) {
    context = options; cancelled = Boolean(location.search || location.hash || context.cancelled?.());
    if (!hasPending()) return false;
    observer = new MutationObserver(reconsider);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'aria-hidden'] });
    document.addEventListener('visibilitychange', reconsider);
    show(); return hasPending();
  }
  window.TurtleReleaseNotes = { start, hasPending, cancel };
})();
