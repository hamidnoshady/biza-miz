(function () {
  function onReady(fn) {
    if ('loading' === document.readyState) {
      document.addEventListener('DOMContentLoaded', fn);
    } else {
      fn();
    }
  }

  document.addEventListener('submit', function (event) {
    var form = event.target;
    if (!form || !form.getAttribute) return;
    var message = form.getAttribute('data-confirm');
    if (message && !window.confirm(message)) {
      event.preventDefault();
    }
  });

  // Double-click safety: a form that moves data says it is busy and disables
  // its submit controls until the browser navigates. The server still refuses
  // a duplicate job; this is the visible half of the same rule (#1206 UX-03).
  document.addEventListener('submit', function (event) {
    if (event.defaultPrevented) return;
    var form = event.target;
    if (!form || !form.hasAttribute || !form.hasAttribute('data-pos-busy')) return;
    form.setAttribute('aria-busy', 'true');
    var buttons = form.querySelectorAll('button[type=submit], input[type=submit]');
    window.setTimeout(function () {
      for (var i = 0; i < buttons.length; i++) {
        buttons[i].disabled = true;
      }
    }, 0);
  });

  onReady(function () {
    var bulk = document.querySelector('[data-pos-queue-bulk]');
    var master = document.getElementById('pos-queue-select-all');
    var retry = document.getElementById('pos-queue-retry-selected');
    var boxes = bulk ? bulk.querySelectorAll('input.pos-queue-select') : [];

    function selectedCount() {
      var count = 0;
      for (var i = 0; i < boxes.length; i++) {
        if (boxes[i].checked) count++;
      }
      return count;
    }

    function refreshSelection() {
      var count = selectedCount();
      if (retry) {
        retry.disabled = 0 === count;
        retry.setAttribute('aria-disabled', 0 === count ? 'true' : 'false');
      }
      if (master) {
        master.checked = boxes.length > 0 && count === boxes.length;
        master.indeterminate = count > 0 && count < boxes.length;
      }
    }

    if (master && bulk) {
      master.addEventListener('change', function () {
        for (var i = 0; i < boxes.length; i++) {
          boxes[i].checked = master.checked;
        }
        refreshSelection();
      });
    }
    if (bulk) {
      bulk.addEventListener('change', function (event) {
        if (event.target && event.target.classList && event.target.classList.contains('pos-queue-select')) {
          refreshSelection();
        }
      });
    }
    refreshSelection();

    document.addEventListener('click', function (event) {
      var target = event.target;
      var button = target && target.closest ? target.closest('[data-pos-dismiss]') : null;
      if (!button) return;
      var selector = button.getAttribute('data-pos-dismiss');
      var panel = selector ? document.querySelector(selector) : null;
      if (panel) {
        panel.hidden = true;
      }
    });
  });
})();
