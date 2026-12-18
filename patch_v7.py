from pathlib import Path

root=Path('/mnt/data/xwallet_v7_work/public/wallet.html')
s=root.read_text(errors='ignore')
# Replace legacy mobile Wallet action: navigate to the actual Wallet dashboard instead of opening avatar selector.
old='''<button type="button" onclick="if(typeof toggleWalletList==='function'){toggleWalletList()}else if(typeof toggleMainMenu==='function'){toggleMainMenu()}"><span class="xw-nav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="15" rx="2.5"/><path d="M3 9h18M16 15h2M6 6V4.5A1.5 1.5 0 0 1 7.5 3H19"/></svg></span>Wallet</button>'''
new='''<button type="button" aria-label="Open Wallet dashboard" onclick="(function(){var f=document.getElementById('xw-app-frame');if(f){f.src='/pages/dashboard.html';history.replaceState({view:'wallet'},'','/wallet.html?view=wallet');document.querySelectorAll('#xw-app-shell [data-page]').forEach(function(b){b.classList.toggle('active',b.dataset.page==='wallet')});}else{window.location.href='/wallet.html?view=wallet';}})()"><span class="xw-nav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="15" rx="2.5"/><path d="M3 9h18M16 15h2M6 6V4.5A1.5 1.5 0 0 1 7.5 3H19"/></svg></span>Wallet</button>'''
if old not in s: print('WARNING mobile wallet markup exact match not found')
else: s=s.replace(old,new,1)
# Help & Support routes to in-app FAQ instead of separate marketing page.
s=s.replace('<a class="action-item-btn" href="/marketing/9.html" target="_blank" onclick="toggleMainMenu()" style="text-decoration:none;color:#fff;">','<a class="action-item-btn" href="/wallet.html?view=faq" onclick="toggleMainMenu()" style="text-decoration:none;color:#fff;">',1)
# Make menu selection state track the open dropdown.
s=s.replace("""function toggleMainMenu() {
    const panel = document.getElementById('main-menu-panel');
    if (panel.style.display === 'flex') {
        panel.style.display = 'none';
        document.removeEventListener('click', closeMainMenuOnOutside);
    } else {
        panel.style.display = 'flex';
        setTimeout(() => document.addEventListener('click', closeMainMenuOnOutside), 0);
    }
}
function closeMainMenuOnOutside() {
    document.getElementById('main-menu-panel').style.display = 'none';
    document.removeEventListener('click', closeMainMenuOnOutside);
}""","""function toggleMainMenu() {
    const panel = document.getElementById('main-menu-panel');
    const header = document.getElementById('custom-header-user');
    if (panel.style.display === 'flex') {
        panel.style.display = 'none';
        if (header) header.classList.remove('menu-open');
        document.removeEventListener('click', closeMainMenuOnOutside);
    } else {
        panel.style.display = 'flex';
        if (header) header.classList.add('menu-open');
        setTimeout(() => document.addEventListener('click', closeMainMenuOnOutside), 0);
    }
}
function closeMainMenuOnOutside() {
    const panel = document.getElementById('main-menu-panel');
    const header = document.getElementById('custom-header-user');
    if (panel) panel.style.display = 'none';
    if (header) header.classList.remove('menu-open');
    document.removeEventListener('click', closeMainMenuOnOutside);
}""",1)

css=r'''
<style id="xw-v7-consistent-navy-theme">
:root{--xw-bg:#080f20;--xw-panel:#101d34;--xw-panel-2:#122541;--xw-line:#29466e;--xw-blue:#168cff;--xw-cyan:#42c8ff}
/* Profile/avatar, Connect Wallet and every settings sub-panel use the existing navy theme. */
#main-menu-panel .action-card,
#wallet-list-panel .panel-content,
#action-menu-modal .action-card,
#edit-name-panel .edit-content-container,
#settings-panel .edit-content-container,
#connect-wallet-panel .edit-content-container,
#language-panel .edit-content-container,
#autolock-panel .edit-content-container,
#auto-lock-panel .edit-content-container,
.full-view .edit-content-container{background:linear-gradient(145deg,#101d34 0%,#0b1730 100%)!important;color:#edf5ff!important;border:1px solid #29466e!important;box-shadow:0 18px 48px rgba(0,0,0,.42)!important}
#main-menu-panel .action-card{border-radius:18px!important;overflow:hidden!important}
#wallet-list-panel{background:rgba(2,8,22,.78)!important;backdrop-filter:blur(12px)!important;-webkit-backdrop-filter:blur(12px)!important}
#wallet-list-panel .panel-content{width:min(92vw,520px)!important;max-width:520px!important;border-radius:22px!important}
#wallet-list-panel .wallet-item-box,
#wallet-list-panel .wallet-icon-bg,
#wallet-list-panel .opt-avatar{background:#142642!important;border-color:#29466e!important}
#wallet-list-panel .wallet-item-box{border:1px solid rgba(76,160,255,.22)!important}
#wallet-list-panel .contact-service-btn,
#wallet-list-panel .panel-close-btn,
#action-menu-modal .action-item-btn{background:#10213b!important;color:#eaf4ff!important;border-color:#29466e!important}
#action-menu-modal .action-card{border-radius:18px!important;overflow:hidden!important}
#settings-panel,#connect-wallet-panel,#language-panel,#edit-name-panel,
#autolock-panel,#auto-lock-panel,.full-view{background:#080f20!important;color:#edf5ff!important}
.full-view .edit-content-container{min-height:100dvh!important;overflow-y:auto!important;padding:calc(76px + env(safe-area-inset-top)) 20px 28px!important;box-sizing:border-box!important}
.full-view .edit-nav{padding:14px 0 26px!important;min-height:58px!important;flex-shrink:0!important}
.full-view .nav-icon{color:#dcecff!important;background:#102541!important;border:1px solid #2d5b8e!important;border-radius:10px!important;padding:7px 12px!important;line-height:1!important}
.full-view .nav-title{color:#f2f7ff!important}
#settings-panel .menu-box,.full-view .menu-box{background:#10213b!important;border:1px solid #294b76!important;border-radius:18px!important;overflow:hidden!important}
#settings-panel .menu-item,.full-view .menu-item{background:transparent!important;border-bottom:1px solid rgba(93,151,216,.22)!important;color:#edf5ff!important}
#settings-panel .menu-item:last-child,.full-view .menu-item:last-child{border-bottom:0!important}
#settings-panel .section-label,.full-view .section-label{color:#9fc8f5!important}
#settings-panel .autolock-desc,.full-view .autolock-desc{color:#c4d8f2!important}
#settings-panel .custom-input-wrapper,.full-view .custom-input-wrapper{background:#10213b!important;border:1px solid #294b76!important;color:#edf5ff!important}
#connect-wallet-panel .wallet-connect-item,#connect-wallet-panel .wallet-option,
#connect-wallet-panel .connected-wallet-card,#connect-wallet-panel .wallet-connect-list>div{background:#10213b!important;border-color:#294b76!important;color:#edf5ff!important}
#connect-wallet-panel .edit-nav{margin-top:0!important}
/* The VIP label is neutral/blue at rest; the blue outline appears only while its menu is open. */
#custom-header-user .vip-badge{color:#dcecff!important;background:transparent!important;border:1px solid transparent!important;border-radius:9px!important;padding:4px 7px!important;transition:all .18s ease}
#custom-header-user .vip-badge svg{stroke:#42c8ff!important}
#custom-header-user .vip-badge #vip-badge-text{color:#dcecff!important}
#custom-header-user .header-trigger{border:1px solid transparent!important;border-radius:12px!important;padding:2px 6px!important;transition:all .18s ease}
#custom-header-user.menu-open .header-trigger{background:#102541!important;border:1px solid #39aaff!important;box-shadow:0 0 0 2px rgba(57,170,255,.12)!important}
#custom-header-user.menu-open .vip-badge{border-color:#39aaff!important;color:#42c8ff!important}
#custom-header-user.menu-open .vip-badge #vip-badge-text{color:#42c8ff!important}
#custom-header-user .header-arrow{color:#dcecff!important}
#main-menu-panel .menu-icon,#main-menu-panel svg{stroke:#42c8ff!important}
#main-menu-panel .action-item-btn{background:#10213b!important;color:#edf5ff!important;border-bottom:1px solid rgba(93,151,216,.22)!important}
#main-menu-panel .action-item-btn:hover{background:#173253!important}
#main-menu-panel .menu-divider{background:rgba(93,151,216,.2)!important}
#main-menu-panel .cancel-text{background:#0b1730!important}
@media(max-width:850px){
 .full-view .edit-content-container{padding-top:calc(82px + env(safe-area-inset-top))!important;padding-left:16px!important;padding-right:16px!important}
 .full-view .edit-nav{padding-top:12px!important;padding-bottom:24px!important}
 #wallet-list-panel .panel-content{max-height:calc(100dvh - 150px - env(safe-area-inset-top))!important;overflow-y:auto!important}
}
</style>
'''
s += '\n'+css
root.write_text(s)

# Dashboard page: align the notice/top block width with the rest of the dashboard content on desktop.
p=Path('/mnt/data/xwallet_v7_work/public/pages/dashboard.html')
d=p.read_text(errors='ignore')
d += r'''
<style id="xw-v7-dashboard-width-alignment">
@media(min-width:769px){
 .notice-wrapper{width:100%!important;left:auto!important;right:auto!important;margin-left:0!important;margin-right:0!important;display:flex!important;justify-content:stretch!important;}
 .notice-bar{width:100%!important;max-width:1600px!important;min-width:0!important;box-sizing:border-box!important;}
 .welcome-bonus-banner{width:100%!important;max-width:1600px!important;box-sizing:border-box!important;}
 .xw-page-title{max-width:1600px!important;width:100%!important;box-sizing:border-box!important;}
}
</style>
'''
p.write_text(d)

# Trade page: correct desktop order-book structure (it had display:flex on the outer container,
# which laid every row of the order-book horizontally) and align the frame width on desktop/mobile.
p=Path('/mnt/data/xwallet_v7_work/public/pages/trade.html')
t=p.read_text(errors='ignore')
t += r'''
<style id="xw-v7-orderbook-responsive-alignment">
html,body{width:100%!important;max-width:100%!important;overflow-x:hidden!important}
.orderbook-container{display:block!important;width:100%!important;max-width:1600px!important;min-width:0!important;margin:0 auto 16px!important;padding:12px!important;box-sizing:border-box!important;transform:none!important;transform-origin:initial!important;}
.orderbook-container>.header,.orderbook-container>.title-row,.orderbook-container>.col-headers,.orderbook-container>.panels,.orderbook-container>.price-divider,.orderbook-container>.status{width:100%!important;min-width:0!important;box-sizing:border-box!important}
.orderbook-container>.header{display:flex!important;flex-wrap:wrap!important;align-items:center!important;gap:8px!important}
.orderbook-container>.title-row{display:flex!important;justify-content:space-between!important;align-items:center!important;gap:8px!important;flex-wrap:wrap!important;margin:8px 0!important}
.orderbook-container>.col-headers{display:grid!important;grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:6px!important}
.orderbook-container>.panels{display:flex!important;flex-direction:row!important;align-items:stretch!important;gap:0!important;overflow:hidden!important}
.orderbook-container>.panels>.panel{display:block!important;flex:1 1 50%!important;width:50%!important;min-width:0!important;max-width:50%!important}
.orderbook-container>.price-divider{display:flex!important;align-items:center!important;gap:8px!important}
.main-wrapper,.market-data-container{width:100%!important;max-width:1600px!important;box-sizing:border-box!important;margin-left:auto!important;margin-right:auto!important}
@media(min-width:769px){
 .orderbook-container,.market-data-container{width:100%!important;max-width:1600px!important}
 .orderbook-container{min-height:0!important}
}
@media(max-width:768px){
 body{padding-left:8px!important;padding-right:8px!important}
 .orderbook-container{width:100%!important;max-width:100%!important;margin-left:0!important;margin-right:0!important;padding:8px!important;transform:none!important}
 .orderbook-container>.panels>.panel{flex:1 1 50%!important;width:50%!important;max-width:50%!important}
 .market-data-container{width:100%!important;max-width:100%!important;margin-left:0!important;margin-right:0!important}
}
</style>
'''
p.write_text(t)
