/**
 * SceneLink Onboarding Flow
 * 
 * First-visit welcome modal with preference capture.
 * Integrates with SLState to personalize experience.
 * Shows only once (tracked via localStorage.sl_onboarded).
 */
(function(){
    'use strict';

    var ONBOARDED_KEY = 'sl_onboarded';
    var PREFS_KEY = 'sl_user_preferences';
    var interrupted = false;
    // Explicit venue/auth flows take precedence for this visit, without marking
    // onboarding complete or changing the user's saved preferences.
    function interrupt(){
        interrupted = true;
        if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
        overlay = null;
    }
    window.addEventListener('sl:explicit-modal', interrupt);
    function onInteraction(e){
        var target = e.target;
        if (!target || !target.closest || target.closest('#sl-ob-overlay')) return;
        if (target.closest('button, a[href], input, textarea, select, [contenteditable], [role="button"], [role="tab"]')) interrupt();
    }
    // Once a visitor starts navigating or editing, welcome can wait until a
    // future visit. Capture runs before click handlers open their own dialogs.
    document.addEventListener('click', onInteraction, true);
    document.addEventListener('focusin', onInteraction, true);

    // Skip if already onboarded/dismissed OR on auth-only pages
    function shouldShow(){
        if (interrupted || document.querySelector('.sl-vd-overlay.sl-open, .sl-auth-overlay.open')) return false;
        var v = localStorage.getItem(ONBOARDED_KEY);
        if (v === '1' || v === 'dismissed') return false;
        var path = window.location.pathname;
        // Don't show on business dashboard or plain auth pages
        if (/business\.html|\/business$/.test(path)) return false;
        return true;
    }

    // Inject styles
    function injectStyles(){
        if (document.getElementById('sl-ob-styles')) return;
        var css = `
        #sl-ob-overlay {
            position: fixed; inset: 0; z-index: 100000;
            background: rgba(4,5,7,0.72); backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
            display: flex; align-items: center; justify-content: center;
            padding: 16px; animation: slobFade 0.35s ease;
            font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        @keyframes slobFade { from { opacity: 0; } to { opacity: 1; } }
        @keyframes slobRise { from { opacity: 0; transform: translateY(18px) scale(.98); } to { opacity: 1; transform: none; } }
        @keyframes slobStep { from { opacity: 0; transform: translateX(10px); } to { opacity: 1; transform: none; } }
        #sl-ob-modal {
            position: relative; width: 100%; max-width: 520px; box-sizing: border-box;
            background: radial-gradient(120% 70% at 50% -10%, rgba(212,175,55,0.16), transparent 60%), linear-gradient(180deg, #16181c, #0d0f12);
            border: 1px solid rgba(212,175,55,0.22); border-radius: 22px;
            padding: 18px 28px 24px; color: #fff;
            box-shadow: 0 30px 90px rgba(0,0,0,0.65), inset 0 1px 0 rgba(255,255,255,0.05);
            animation: slobRise 0.45s cubic-bezier(.2,.9,.25,1);
            max-height: calc(100dvh - 32px); overflow-y: auto; overscroll-behavior: contain;
        }
        #sl-ob-modal *, #sl-ob-modal *::before { box-sizing: border-box; }
        .sl-ob-top { display: flex; align-items: center; gap: 14px; margin: 0 -10px 18px 0; }
        .sl-ob-progress { flex: 1; display: flex; gap: 6px; }
        .sl-ob-dot { flex: 1; height: 4px; background: rgba(255,255,255,0.1); border-radius: 4px; transition: background 0.3s; }
        .sl-ob-dot.active { background: linear-gradient(90deg, #D4AF37, #f5d670); }
        .sl-ob-stepcount { font-size: 12px; font-weight: 600; color: rgba(255,255,255,0.45); white-space: nowrap; font-variant-numeric: tabular-nums; }
        .sl-ob-close {
            flex: none; width: 36px; height: 36px; border-radius: 50%;
            background: rgba(255,255,255,0.06); color: rgba(255,255,255,0.8);
            border: 1px solid rgba(255,255,255,0.08); cursor: pointer; padding: 0;
            display: inline-flex; align-items: center; justify-content: center; transition: background .2s, color .2s;
        }
        .sl-ob-close svg { width: 16px; height: 16px; stroke: currentColor; stroke-width: 2.2; fill: none; stroke-linecap: round; }
        .sl-ob-close:hover { background: rgba(255,255,255,0.12); color: #fff; }
        .sl-ob-step { display: none; }
        .sl-ob-step.active { display: block; animation: slobStep .3s ease; }
        .sl-ob-mark {
            width: 72px; height: 72px; margin: 2px auto 14px; border-radius: 22px;
            display: flex; align-items: center; justify-content: center; overflow: hidden; position: relative;
            background: radial-gradient(circle at 50% 30%, rgba(212,175,55,0.22), rgba(212,175,55,0.04) 70%);
            border: 1px solid rgba(212,175,55,0.35); box-shadow: 0 10px 30px rgba(212,175,55,0.15);
        }
        .sl-ob-mark .sl-ob-pin { position: relative; width: 40px; height: 52px; overflow: hidden; }
        .sl-ob-mark .sl-ob-pin img { position: absolute; width: 134px; max-width: none; height: auto; left: -48px; top: -6px; }
        .sl-ob-mark svg { width: 30px; height: 30px; fill: none; stroke: #e7c65a; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
        .sl-ob-title {
            font-size: 26px; line-height: 1.15; font-weight: 800; text-align: center;
            margin: 0 0 8px; letter-spacing: -0.02em;
            background: linear-gradient(135deg, #fff 30%, #e7c65a);
            -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent;
        }
        .sl-ob-sub { font-size: 15px; color: rgba(255,255,255,0.68); text-align: center; margin: 0 auto 20px; line-height: 1.5; max-width: 400px; }
        .sl-ob-feature-list { list-style: none; padding: 0; margin: 0 0 14px; display: grid; gap: 8px; }
        .sl-ob-feature-list li {
            display: flex; align-items: center; gap: 14px; padding: 12px 14px;
            border-radius: 14px; background: rgba(255,255,255,0.035); border: 1px solid rgba(255,255,255,0.06);
        }
        .sl-ob-ico {
            flex: none; width: 38px; height: 38px; border-radius: 11px;
            display: inline-flex; align-items: center; justify-content: center;
            background: linear-gradient(135deg, rgba(212,175,55,0.24), rgba(212,175,55,0.08));
            border: 1px solid rgba(212,175,55,0.3);
        }
        .sl-ob-ico svg { width: 19px; height: 19px; fill: none; stroke: #f0d06a; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
        .sl-ob-feat { min-width: 0; }
        .sl-ob-feat strong { display: block; font-size: 15px; font-weight: 700; color: #fff; line-height: 1.3; }
        .sl-ob-feat span { display: block; font-size: 13px; color: rgba(255,255,255,0.6); line-height: 1.4; margin-top: 1px; }
        .sl-ob-fine { font-size: 11.5px; line-height: 1.45; color: rgba(255,255,255,0.4); text-align: center; margin: 0; }
        .sl-ob-section-title { font-size: 12px; font-weight: 700; letter-spacing: .1em; text-transform: uppercase; color: #D4AF37; margin: 16px 0 10px; }
        .sl-ob-section-title:first-of-type { margin-top: 0; }
        .sl-ob-chips { display: flex; flex-wrap: wrap; gap: 8px; }
        .sl-ob-chip {
            padding: 8px 14px; min-height: 38px; border-radius: 999px;
            background: rgba(255,255,255,0.045); border: 1px solid rgba(255,255,255,0.1);
            color: rgba(255,255,255,0.88); font: inherit; font-size: 13.5px; font-weight: 600; line-height: 1.2; cursor: pointer; transition: background .2s, border-color .2s, color .2s;
            display: inline-flex; align-items: center; gap: 6px; -webkit-user-select: none; user-select: none;
        }
        .sl-ob-chip:hover { background: rgba(255,255,255,0.09); }
        .sl-ob-chip:focus-visible, .sl-ob-btn:focus-visible, .sl-ob-close:focus-visible { outline: 2px solid #f0d06a; outline-offset: 2px; }
        .sl-ob-chip.selected { background: rgba(212,175,55,0.16); border-color: rgba(212,175,55,0.65); color: #f3d572; }
        .sl-ob-chip.selected::before { content: ""; width: 12px; height: 12px; background: currentColor; -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M4 12.5l5 5L20 6.5' fill='none' stroke='black' stroke-width='3.2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center/contain no-repeat; mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M4 12.5l5 5L20 6.5' fill='none' stroke='black' stroke-width='3.2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center/contain no-repeat; }
        .sl-ob-actions { display: flex; gap: 10px; margin-top: 22px; justify-content: space-between; align-items: center; }
        .sl-ob-btn {
            min-height: 46px; padding: 12px 22px; border-radius: 12px;
            font: inherit; font-size: 15px; font-weight: 700; line-height: 1; cursor: pointer; border: none; transition: transform .15s, box-shadow .2s, color .2s, background .2s;
            display: inline-flex; align-items: center; justify-content: center; gap: 8px;
        }
        .sl-ob-btn svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
        .sl-ob-btn-primary { background: linear-gradient(135deg, #e7c65a, #c9a02c); color: #15120a; box-shadow: 0 8px 22px rgba(212,175,55,0.28); }
        .sl-ob-btn-primary:hover { transform: translateY(-1px); box-shadow: 0 10px 26px rgba(212,175,55,0.38); }
        .sl-ob-btn-ghost { background: transparent; color: rgba(255,255,255,0.6); padding-left: 10px; padding-right: 10px; }
        .sl-ob-btn-ghost:hover { color: #fff; }
        .sl-ob-notif-box { background: rgba(212,175,55,0.07); border: 1px solid rgba(212,175,55,0.2); border-radius: 14px; padding: 16px; }
        .sl-ob-notif-box strong { display: block; color: #fff; font-size: 14px; margin-bottom: 10px; }
        .sl-ob-notif-box ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
        .sl-ob-notif-box li { display: flex; align-items: center; gap: 10px; font-size: 14px; color: rgba(255,255,255,0.8); }
        .sl-ob-notif-box li svg { width: 16px; height: 16px; flex: none; fill: none; stroke: #e7c65a; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
        @media (max-width: 480px) {
            #sl-ob-overlay { padding: 12px; }
            #sl-ob-modal { padding: 14px 18px 18px; border-radius: 20px; max-height: calc(100dvh - 24px); }
            .sl-ob-top { margin-bottom: 12px; margin-right: -6px; }
            .sl-ob-mark { width: 60px; height: 60px; border-radius: 18px; margin-bottom: 10px; }
            .sl-ob-mark .sl-ob-pin { width: 34px; height: 44px; }
            .sl-ob-mark .sl-ob-pin img { width: 113px; left: -40px; top: -5px; }
            .sl-ob-title { font-size: 23px; }
            .sl-ob-sub { font-size: 14px; margin-bottom: 14px; }
            .sl-ob-feature-list { gap: 6px; margin-bottom: 10px; }
            .sl-ob-feature-list li { padding: 9px 12px; gap: 12px; }
            .sl-ob-ico { width: 34px; height: 34px; border-radius: 10px; }
            .sl-ob-feat strong { font-size: 14px; }
            .sl-ob-feat span { font-size: 12.5px; }
            .sl-ob-chip { padding: 7px 12px; min-height: 36px; font-size: 13px; }
            .sl-ob-actions { margin-top: 16px; }
            .sl-ob-btn { min-height: 44px; padding: 11px 18px; font-size: 14.5px; }
        }
        @media (max-width: 480px) and (max-height: 760px) {
            .sl-ob-step--chips .sl-ob-mark { display: none; }
            .sl-ob-step--chips .sl-ob-sub { margin-bottom: 12px; }
            .sl-ob-chips { gap: 6px; }
            .sl-ob-chip { min-height: 34px; padding: 6px 11px; }
            .sl-ob-section-title { margin: 12px 0 8px; }
            .sl-ob-step--chips .sl-ob-actions { margin-top: 14px; }
        }
        @media (max-width: 340px) {
            #sl-ob-modal { padding: 12px 14px 16px; }
            .sl-ob-title { font-size: 21px; }
            .sl-ob-feat span { display: none; }
            .sl-ob-chip { padding: 6px 10px; font-size: 12.5px; }
        }
        /* The design-system button reset (44px, square radius, surface fill) is for page buttons; keep the
           onboarding chips as pills (36px still meets touch-target guidance) and the ghost actions flat. */
        html body #sl-ob-modal .sl-ob-chip { min-height: 36px !important; border-radius: 999px !important; border: 1px solid rgba(255,255,255,0.1); background-color: rgba(255,255,255,0.045); font-size: 13.5px; }
        html body #sl-ob-modal .sl-ob-chip.selected { border-color: rgba(212,175,55,0.65); background-color: rgba(212,175,55,0.16); }
        html body #sl-ob-modal .sl-ob-close { border-radius: 50% !important; min-height: 36px !important; background-color: rgba(255,255,255,0.06); }
        html body #sl-ob-modal .sl-ob-btn-ghost { background: transparent !important; border-color: transparent !important; }
        html body #sl-ob-modal .sl-ob-btn-primary { border: 0 !important; border-radius: 12px !important; }
        @media (max-width: 480px) and (max-height: 760px) {
            html body #sl-ob-modal .sl-ob-chip { min-height: 34px !important; font-size: 13px; }
        }
        @media (max-width: 480px) and (max-height: 600px) {
            .sl-ob-mark { display: none; }
            .sl-ob-top { margin-bottom: 10px; }
            .sl-ob-step--chips .sl-ob-sub { display: none; }
            .sl-ob-feature-list li { padding: 8px 12px; }
        }
        @media (prefers-reduced-motion: reduce) { #sl-ob-overlay, #sl-ob-modal, .sl-ob-step.active { animation: none; } }
        `;
        var style = document.createElement('style');
        style.id = 'sl-ob-styles';
        style.textContent = css;
        document.head.appendChild(style);
    }

    var state = {
        step: 0,
        prefs: {
            cuisines: [],
            vibes: [],
            neighborhoods: []
        }
    };

    var CUISINES = ['Italian', 'Japanese', 'Mexican', 'American', 'Seafood', 'Thai', 'Steakhouse', 'Mediterranean', 'French', 'Indian'];
    var VIBES = ['Date Night', 'Cocktail Bar', 'Rooftop', 'Live Music', 'Nightclub', 'Casual', 'Fine Dining', 'Brunch', 'Sports Bar', 'Hidden Gem'];
    var NEIGHBORHOODS = ['Back Bay', 'South End', 'North End', 'Seaport', 'Downtown', 'Cambridge', 'Beacon Hill', 'Fort Point', 'Fenway', 'Somerville'];

    function render(){
        var dots = state.step;
        var html = `
        <div id="sl-ob-modal" role="dialog" aria-modal="true" aria-labelledby="slObTitle${state.step}">
            <div class="sl-ob-top">
                <div class="sl-ob-progress" role="progressbar" aria-label="Welcome steps" aria-valuemin="1" aria-valuemax="4" aria-valuenow="${state.step+1}">
                    <div class="sl-ob-dot ${state.step>=0?'active':''}"></div>
                    <div class="sl-ob-dot ${state.step>=1?'active':''}"></div>
                    <div class="sl-ob-dot ${state.step>=2?'active':''}"></div>
                    <div class="sl-ob-dot ${state.step>=3?'active':''}"></div>
                </div>
                <span class="sl-ob-stepcount">${state.step+1} of 4</span>
                <button class="sl-ob-close" id="slObCloseX" type="button" aria-label="Close welcome"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
            </div>

            <!-- Step 0: Welcome -->
            <div class="sl-ob-step ${state.step===0?'active':''}">
                <div class="sl-ob-mark"><span class="sl-ob-pin"><img src="/images/logo-transparent.png" alt="" width="134" height="134" decoding="async"></span></div>
                <h2 class="sl-ob-title" id="slObTitle0">Welcome to SceneLink</h2>
                <p class="sl-ob-sub">Find your next favorite spot in Boston, then plan the night with friends.</p>
                <ul class="sl-ob-feature-list">
                    <li><span class="sl-ob-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/></svg></span><span class="sl-ob-feat"><strong>Explore Boston</strong><span>Restaurants, bars and nightlife by neighborhood.</span></span></li>
                    <li><span class="sl-ob-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6z"/><path d="M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/></svg></span><span class="sl-ob-feat"><strong>Ask the Concierge</strong><span>Get ideas tailored to your night.</span></span></li>
                    <li><span class="sl-ob-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8.5" r="3.2"/><path d="M3 19.5c.6-3.2 3-5 6-5s5.4 1.8 6 5"/><path d="M15.5 5.6a3 3 0 0 1 0 5.8M17.5 14.7c1.9.6 3.1 2.3 3.5 4.8"/></svg></span><span class="sl-ob-feat"><strong>Plan with friends</strong><span>Invite your crew and vote on where to go.</span></span></li>
                    <li><span class="sl-ob-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-8.8-8.6C1.9 8.2 3.9 4.8 7.2 4.8c2 0 3.4 1.1 4.8 2.9 1.4-1.8 2.8-2.9 4.8-2.9 3.3 0 5.3 3.4 4 6.6C19 15.6 12 20 12 20z"/></svg></span><span class="sl-ob-feat"><strong>Save and share</strong><span>Keep favorites in lists and send them to friends.</span></span></li>
                </ul>
                <p class="sl-ob-fine">Details come from public listings. Confirm with each venue before you go.</p>
                <div class="sl-ob-actions">
                    <button class="sl-ob-btn sl-ob-btn-ghost" id="slObSkip" type="button">Skip</button>
                    <button class="sl-ob-btn sl-ob-btn-primary" id="slObNext" type="button">Let's go <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button>
                </div>
            </div>

            <!-- Step 1: Preferences -->
            <div class="sl-ob-step sl-ob-step--chips ${state.step===1?'active':''}">
                <div class="sl-ob-mark"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6z"/></svg></div>
                <h2 class="sl-ob-title" id="slObTitle1">What are you into?</h2>
                <p class="sl-ob-sub">Pick a few to tailor your picks. Change them anytime.</p>
                <div class="sl-ob-section-title">Cuisines</div>
                <div class="sl-ob-chips" data-group="cuisines">
                    ${CUISINES.map(function(c){ return '<button type="button" class="sl-ob-chip" aria-pressed="false" data-val="'+c+'">'+c+'</button>'; }).join('')}
                </div>
                <div class="sl-ob-section-title">Vibes</div>
                <div class="sl-ob-chips" data-group="vibes">
                    ${VIBES.map(function(v){ return '<button type="button" class="sl-ob-chip" aria-pressed="false" data-val="'+v+'">'+v+'</button>'; }).join('')}
                </div>
                <div class="sl-ob-actions">
                    <button class="sl-ob-btn sl-ob-btn-ghost" id="slObBack" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg> Back</button>
                    <button class="sl-ob-btn sl-ob-btn-primary" id="slObNext" type="button">Next <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button>
                </div>
            </div>

            <!-- Step 2: Neighborhoods -->
            <div class="sl-ob-step sl-ob-step--chips ${state.step===2?'active':''}">
                <div class="sl-ob-mark"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/></svg></div>
                <h2 class="sl-ob-title" id="slObTitle2">Where do you go out?</h2>
                <p class="sl-ob-sub">Choose the neighborhoods you love. We'll show them first.</p>
                <div class="sl-ob-chips" data-group="neighborhoods">
                    ${NEIGHBORHOODS.map(function(n){ return '<button type="button" class="sl-ob-chip" aria-pressed="false" data-val="'+n+'">'+n+'</button>'; }).join('')}
                </div>
                <div class="sl-ob-actions">
                    <button class="sl-ob-btn sl-ob-btn-ghost" id="slObBack" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg> Back</button>
                    <button class="sl-ob-btn sl-ob-btn-primary" id="slObNext" type="button">Next <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button>
                </div>
            </div>

            <!-- Step 3: Notifications -->
            <div class="sl-ob-step ${state.step===3?'active':''}">
                <div class="sl-ob-mark"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/></svg></div>
                <h2 class="sl-ob-title" id="slObTitle3">Stay in the loop</h2>
                <p class="sl-ob-sub">Get a heads-up when friends reach out. You can turn it off anytime.</p>
                <div class="sl-ob-notif-box">
                    <strong>You'll hear about</strong>
                    <ul>
                        <li><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c.7-3.6 3.5-5.5 7-5.5s6.3 1.9 7 5.5"/></svg> Friend requests</li>
                        <li><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/></svg> Plan invitations</li>
                        <li><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5h16v10H9l-5 4z"/></svg> Replies to your activity</li>
                    </ul>
                </div>
                <div class="sl-ob-actions">
                    <button class="sl-ob-btn sl-ob-btn-ghost" id="slObSkipNotif" type="button">Maybe later</button>
                    <button class="sl-ob-btn sl-ob-btn-primary" id="slObEnableNotif" type="button">Turn on notifications</button>
                </div>
            </div>
        </div>`;
        overlay.innerHTML = html;
        bindStep();
    }

    var overlay;

    function bindStep(){
        // Chip selection
        overlay.querySelectorAll('.sl-ob-chips').forEach(function(group){
            var key = group.dataset.group;
            group.querySelectorAll('.sl-ob-chip').forEach(function(chip){
                var val = chip.dataset.val;
                if (state.prefs[key].indexOf(val) !== -1) { chip.classList.add('selected'); chip.setAttribute('aria-pressed', 'true'); }
                chip.addEventListener('click', function(){
                    var idx = state.prefs[key].indexOf(val);
                    if (idx > -1) {
                        state.prefs[key].splice(idx, 1);
                        chip.classList.remove('selected'); chip.setAttribute('aria-pressed', 'false');
                    } else {
                        state.prefs[key].push(val);
                        chip.classList.add('selected'); chip.setAttribute('aria-pressed', 'true');
                    }
                });
            });
        });

        // Nav buttons
        // Every step has its own Next/Back; bind the visible step's buttons, not the first in the DOM.
        var nextBtn = overlay.querySelector('.sl-ob-step.active #slObNext');
        if (nextBtn) nextBtn.addEventListener('click', function(){
            state.step++;
            if (state.step > 3) { complete(); return; }
            render();
        });
        var backBtn = overlay.querySelector('.sl-ob-step.active #slObBack');
        if (backBtn) backBtn.addEventListener('click', function(){
            if (state.step > 0) { state.step--; render(); }
        });
        var skipBtn = overlay.querySelector('#slObSkip');
        if (skipBtn) skipBtn.addEventListener('click', dismiss);
        var closeBtn = overlay.querySelector('#slObCloseX');
        if (closeBtn) closeBtn.addEventListener('click', dismiss);

        var enableN = overlay.querySelector('#slObEnableNotif');
        if (enableN) enableN.addEventListener('click', function(){
            if (window.SLNotifications && typeof SLNotifications.request === 'function') {
                SLNotifications.request().finally(complete);
            } else if ('Notification' in window) {
                Notification.requestPermission().finally(complete);
            } else {
                complete();
            }
        });
        var skipN = overlay.querySelector('#slObSkipNotif');
        if (skipN) skipN.addEventListener('click', dismiss);
    }

    // Phase 7C: dismiss = close without recording prefs; remembered so we
    // don't keep showing the modal to a user who explicitly closed it.
    function dismiss(){
        try { localStorage.setItem(ONBOARDED_KEY, 'dismissed'); } catch(_){}
        if (window.SLAnalytics) SLAnalytics.track('onboarding_dismissed');
        if (overlay) {
            overlay.style.opacity = '0';
            overlay.style.transition = 'opacity 0.3s';
            setTimeout(function(){ if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 300);
        }
    }

    function complete(){
        // Save preferences
        try { localStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs)); } catch(_){}
        localStorage.setItem(ONBOARDED_KEY, '1');
        // Dispatch event so concierge / feed can use preferences
        try {
            window.dispatchEvent(new CustomEvent('sl:onboarded', { detail: state.prefs }));
        } catch(_){}
        // Analytics
        if (window.SLAnalytics) SLAnalytics.track('onboarding_complete', { prefs: state.prefs });
        // Fade out
        if (overlay) {
            overlay.style.opacity = '0';
            overlay.style.transition = 'opacity 0.3s';
            setTimeout(function(){ if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 300);
        }
    }

    function start(){
        if (!shouldShow() || (overlay && overlay.isConnected)) return;
        injectStyles();
        overlay = document.createElement('div');
        overlay.id = 'sl-ob-overlay';
        document.body.appendChild(overlay);
        render();
        // Phase 8F: never let the overlay trap the user.
        // Dismiss on Escape key and on backdrop click (clicking outside the modal).
        overlay.addEventListener('mousedown', function(e){
            if (e.target === overlay) dismiss();
        });
        var escHandler = function(e){
            if (overlay && overlay.isConnected && (e.key === 'Escape' || e.keyCode === 27)) {
                dismiss();
                document.removeEventListener('keydown', escHandler);
            }
        };
        document.addEventListener('keydown', escHandler);
        if (window.SLAnalytics) SLAnalytics.track('onboarding_start');
    }

    // Expose global API
    window.SLOnboarding = {
        start: start,
        reset: function(){ localStorage.removeItem(ONBOARDED_KEY); localStorage.removeItem(PREFS_KEY); },
        getPrefs: function(){
            try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'); }
            catch(_){ return {}; }
        },
        isComplete: function(){ return localStorage.getItem(ONBOARDED_KEY) === '1'; }
    };

    // Phase 7C: defer onboarding so the hero is fully visible first.
    // - Wait at least 4 seconds after page is interactive
    // Explicit interactions never trigger an unrelated welcome modal.
    function autoStart(){
        var fired = false;
        function go(){
            if (fired) return;
            fired = true;
            window.removeEventListener('scroll', go);
            start();
        }
        setTimeout(go, 4000);
        window.addEventListener('scroll', go, { passive: true, once: true });
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', autoStart);
    } else {
        autoStart();
    }
})();