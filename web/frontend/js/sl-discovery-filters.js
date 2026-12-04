/* Only controls supported by the canonical venue directory are offered. */
(function () {
  'use strict';
  var keys = ['type', 'cuisine', 'neighborhood', 'vibe', 'price_level', 'features'];
  function type(value) {
    value = ({ hot: 'nightclub', rooftop: 'rooftop_bar' })[value] || value || 'all';
    var select = document.querySelector('#slDiscoveryFilters [name="type"]');
    return select && Array.from(select.options).some(function (option) { return option.value === value; }) ? value : 'all';
  }
  window.SLDiscoveryFilters = {
    type: type,
    mount: function (options) {
      var overlay = document.getElementById('slFilterOverlay'), form = document.getElementById('slDiscoveryFilters');
      var trigger = document.getElementById('slFilterBtn'), close = document.getElementById('slFilterClose');
      if (!overlay || !form || !trigger) return;
      var previousFocus, previousOverflow;
      function syncPresets(){
        form.querySelectorAll('[data-filter-preset]').forEach(function(preset){
          var field=form.elements.namedItem(preset.dataset.filterField);if(!field)return;
          var values=preset.dataset.filterField==='features'?field.value.split(','):[field.value];
          preset.setAttribute('aria-pressed',String(values.some(function(value){return value.trim().toLowerCase()===(preset.dataset.filterValue||'').toLowerCase();})));
        });
      }
      function dismiss() { overlay.classList.remove('active'); document.body.style.overflow = previousOverflow || ''; if (previousFocus && previousFocus.isConnected) previousFocus.focus(); }
      trigger.onclick = function () {
        window.dispatchEvent(new CustomEvent('sl:explicit-modal'));
        var values = options.read(); previousFocus = document.activeElement;
        previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        keys.forEach(function (key) { var field=form.elements.namedItem(key); if(field)field.value = values[key] || (key === 'type' ? 'all' : ''); });
        syncPresets();
        overlay.classList.add('active'); close.focus();
      };
      close.onclick = dismiss;
      overlay.addEventListener('click', function (event) { if (event.target === overlay) dismiss(); });
      overlay.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); dismiss(); }
        if (event.key === 'Tab') {
          var controls = Array.from(overlay.querySelectorAll('button:not([disabled]),input,select'));
          var first = controls[0], last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
      });
      form.onsubmit = function (event) {
        event.preventDefault();
        var values = {};
        keys.forEach(function (key) { var field=form.elements.namedItem(key);values[key] = field ? field.value.trim() : ''; });
        values.type = type(values.type);
        dismiss(); options.apply(values);
      };
      document.getElementById('slFilterReset').onclick = function () {
        dismiss(); options.apply({ type: 'all', cuisine: '', neighborhood: '', vibe: '', price_level: '', features: '' });
      };
      form.addEventListener('click', function(event) {
        var preset=event.target.closest('[data-filter-preset]');if(!preset)return;
        var field=form.elements.namedItem(preset.dataset.filterField);if(!field)return;
        var value=preset.dataset.filterValue||'';
        if(preset.dataset.filterField==='features'){
          var items=field.value.split(',').map(function(s){return s.trim();}).filter(Boolean);
          var index=items.findIndex(function(s){return s.toLowerCase()===value.toLowerCase();});
          if(index>=0)items.splice(index,1);else if(items.length<6)items.push(value);
          field.value=items.join(', ');preset.setAttribute('aria-pressed',String(index<0));
        }else field.value=field.value.trim().toLowerCase()===value.trim().toLowerCase()?'':value;
        field.dispatchEvent(new Event('input',{bubbles:true}));
      });
      form.addEventListener('input',syncPresets);
    }
  };
})();
