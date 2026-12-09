export const filmMenuSvg='<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';
export const filmMenuCss=`[data-silver=true] .ti-film-menu{box-sizing:border-box;position:relative;display:inline-flex;align-items:center;justify-content:center;width:40px;height:40px;min-width:40px;min-height:40px;padding:0;border:0;background:transparent;box-shadow:none;color:#f2f4f8;backdrop-filter:none;cursor:pointer;touch-action:manipulation}
[data-silver=true] .ti-film-menu::before{content:'';position:absolute;inset:4px;border-radius:50%;border:1px solid rgba(255,255,255,.22);background:rgba(11,12,15,.68);backdrop-filter:blur(8px)}
[data-silver=true] .ti-film-menu svg{position:absolute;inset:0;margin:auto;pointer-events:none}
[data-silver=true] figcaption{background:linear-gradient(to top,rgba(11,12,15,.82) 0%,rgba(11,12,15,.32) 55%,transparent 100%)}
[data-silver=true] :is(.ti-darkroom-shimmer,.ti-sbx-shimmer){background:linear-gradient(110deg,transparent 20%,rgba(238,244,255,.13),transparent 80%);animation:ti-silver-scan 2.6s ease-in-out infinite}
@keyframes ti-silver-scan{from{transform:translateX(-100%)}to{transform:translateX(100%)}}
[data-silver=true]>img{filter:none;transform:scale(1.025);transition:opacity 400ms cubic-bezier(.22,1,.36,1),transform 400ms cubic-bezier(.22,1,.36,1)}[data-silver=true]>img.is-loaded{filter:none;transform:scale(1)}
@media(prefers-reduced-motion:reduce){[data-silver=true] :is(.ti-darkroom-shimmer,.ti-sbx-shimmer){animation:none}[data-silver=true]>img{transform:none;transition:none}}
[data-silver=true] .ti-film-menu:active{transform:scale(.96);opacity:.85;transition:transform 100ms ease-out,opacity 100ms ease-out}
@media(prefers-reduced-motion:reduce){[data-silver=true] .ti-film-menu:active{transform:none;transition:none}}`;
