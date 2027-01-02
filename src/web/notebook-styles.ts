export const notebookStyles = `
    :host{display:block;max-width:850px;color:var(--ink);font:400 17px/26px Lato,Arial,sans-serif}
    .book-head{font:300 40px/44px Lato,Arial,sans-serif;margin:24px 0 8px}
    .book-meta{color:var(--i2);font-size:15px;margin:0 0 28px}
    .migration-action{display:grid;justify-items:start;gap:12px;margin:0 0 24px}
    .migration-action .book-meta{margin:0}
    .preview{display:block;width:100%;min-height:230px;text-align:left;padding:32px 36px;border:1px solid var(--line);border-radius:8px;color:var(--ink);background:repeating-linear-gradient(to bottom,transparent 0 25px,color-mix(in srgb,var(--ink) 7.5%,transparent) 25px 26px);background-color:var(--base)}
    .preview strong{display:block;font:300 28px/34px Lato,Arial,sans-serif;margin-bottom:20px}
    .preview small{font:400 17px/26px Lato,Arial,sans-serif;color:var(--i2)}
    .page-shell{position:fixed;inset:0;z-index:110;background:var(--base);color:var(--ink);padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
    .page-scroll{height:100%;overflow:auto;overscroll-behavior:contain;padding:32px 0 108px;scrollbar-width:none}
    .page-paper{position:relative;width:min(800px,100%);min-height:100%;margin:auto;padding:0 24px}
    .ink-canvas{position:absolute;top:0;left:0;z-index:2;pointer-events:none}
    .page-head{min-height:26px;margin-bottom:24px;padding:0;background:transparent}
    .page-signpost{color:var(--ink);font:400 17px/22px Lato,Arial,sans-serif;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .page-signpost button{display:block;width:100%;min-height:44px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left;font:inherit}
    .page-title{display:block;width:100%;min-height:44px;border:0;background:transparent;color:var(--ink);font:inherit}
    .page-title:focus-visible,.page-signpost button:focus-visible,.surface:focus-within{outline:2px solid var(--active);outline-offset:2px}
    .page-state{display:flex;align-items:center;gap:8px;margin-top:2px;color:var(--i2);font:400 15px/21px Lato,Arial,sans-serif}
    .page-state:before{content:'';width:7px;height:7px;border-radius:50%;background:var(--done)}
    .page-state.unsaved:before{background:var(--changed)}
    .surface{position:relative;min-height:calc(100dvh - 210px);background:repeating-linear-gradient(to bottom,transparent 0 25px,color-mix(in srgb,var(--ink) 7.5%,transparent) 25px 26px)}
    .surface .ProseMirror{position:relative;z-index:1;min-height:calc(100dvh - 300px);outline:none;white-space:pre-wrap;overflow-wrap:anywhere;font:400 17px/26px Lato,Arial,sans-serif}
    .surface .ProseMirror>*+*{margin-top:26px}
    .surface .ProseMirror p{margin:0}
    .surface .ProseMirror p+p{margin-top:0}
    .surface .ProseMirror :is(h1,h2,h3){font-weight:700;margin:24px 0 0;letter-spacing:0}
    .surface .ProseMirror h1{font-size:30px;line-height:36px}
    .surface .ProseMirror h2{font-size:24px;line-height:30px}
    .surface .ProseMirror h3{font-size:20px;line-height:26px}
    .surface .ProseMirror :is(ul,ol){padding-left:1.5em}
    .surface .ProseMirror img{display:block;max-width:100%;height:auto;border-radius:8px}
    .surface .ProseMirror ul{list-style:disc}.surface .ProseMirror ol{list-style:decimal}
    .surface .ProseMirror li{display:list-item}
    .page-close,.page-more{position:fixed;top:calc(12px + env(safe-area-inset-top));z-index:112;width:44px;height:44px;background:transparent;color:var(--ink);font-size:20px}
    .page-close{right:calc(16px + env(safe-area-inset-right))}
    .page-more{right:calc(68px + env(safe-area-inset-right));font-size:15px}
    .page-foot{position:fixed;left:0;right:0;bottom:calc(24px + env(safe-area-inset-bottom));z-index:112;display:flex;justify-content:center;align-items:center;pointer-events:none}
    .toolbar{display:flex;align-items:center;max-width:calc(100% - 24px);height:52px;padding:0 4px;border:1px solid var(--line);border-radius:14px;background:var(--base);pointer-events:auto}
    .toolbar-tools{display:flex;min-width:0;overflow-x:auto;scrollbar-width:none}.toolbar-tools::-webkit-scrollbar{display:none}
    .toolbar button{flex:none;min-width:44px;height:44px;padding:0 10px;border:0;border-radius:8px;background:transparent;color:var(--i2);font:400 15px/20px Lato,Arial,sans-serif}
    .toolbar button[aria-pressed=true]{color:var(--ink);box-shadow:inset 0 -2px var(--active)}
    .toolbar button:focus-visible,.page-close:focus-visible,.page-more:focus-visible{outline:2px solid var(--active)}
    .toolbar .save-page{color:var(--ink);border-left:1px solid var(--line);border-radius:0;background:var(--base)}
    .style-menu{position:absolute;bottom:60px;left:max(12px,env(safe-area-inset-left));z-index:114;width:220px;max-height:min(60dvh,420px);overflow:auto;padding:8px;border:1px solid var(--line);border-radius:14px;background:var(--float);box-shadow:0 8px 28px color-mix(in srgb,var(--ink) 12%,transparent);pointer-events:auto}
    .style-menu button{display:block;width:100%;min-height:44px;padding:8px 12px;text-align:left;border-radius:8px;color:var(--ink)}
    .style-menu button[aria-checked=true]{background:var(--side)}
    .style-menu button:focus-visible{outline:2px solid var(--active)}
    .history-panel{position:fixed;right:16px;top:68px;z-index:113;width:min(360px,calc(100vw - 32px));max-height:65vh;overflow:auto;padding:16px;border:1px solid var(--line);border-radius:14px;background:var(--float)}
    .history-panel .row{width:100%}
    .history-revision{padding:8px 0;border-bottom:1px solid var(--line)}
    .history-revision:last-child{border-bottom:0}
    .revisions{white-space:pre-wrap;background:var(--side);padding:16px;max-height:200px;overflow:auto}
    .collision{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin:12px 0}
    .collision h3{font:700 13px/16px Lato,Arial,sans-serif;margin-bottom:8px}
    .collision pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:240px;overflow:auto;padding:12px;background:var(--side);font:400 15px/21px Lato,Arial,sans-serif}
    @media(max-width:699px){.collision{grid-template-columns:1fr}}
    @media(max-width:560px){.page-scroll{padding-top:16px}.page-paper{width:100%;padding:0 16px}.page-foot{justify-content:flex-start;padding-left:calc(12px + env(safe-area-inset-left))}.page-head{padding-right:104px}}
`
