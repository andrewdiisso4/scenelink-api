/* Compatibility adapter. The page controller owns the selected venue popup;
 * legacy decoration must never replace server-confirmed Save or Plan controls. */
(function(){
  'use strict';
  function pickReserveButton(){ return null; }
  function upgrade(venue){
    if(!venue||!venue.id)return;
    const current=window.__slExploreData;
    if(current&&current.getActiveId&&current.getActiveId()!==venue.id)return;
    const save=document.getElementById('slCardSaveBtn');
    if(save){save.type='button';save.dataset.slAction='save';save.dataset.slVenueId=venue.id;save.setAttribute('aria-label','Save '+venue.name);}
    const plan=document.getElementById('slCardPlanBtn');
    if(plan){plan.type='button';plan.dataset.slAction='plan';plan.dataset.slVenueId=venue.id;}
    if(window.SLVenueActions)window.SLVenueActions.syncButtons();
  }
  window.SLMapPopupPremium={upgrade,applyCorrections:venue=>venue,isInWater:()=>false,
    premiumFallback:()=>'/assets/img/placeholder-venue.svg',pickReserveButton};
})();
