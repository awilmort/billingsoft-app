/*
 * BillingSoft embeddable certification component, version 1.
 *
 * Shows BillingSoft's digital certificate upload and DGII certification inside your own pages, so
 * your customers never leave your product. Your server asks BillingSoft for a session
 * (POST /v1/certification/sessions) and gives the page the URL it answers; this script opens it in
 * an iframe, keeps its height, and tells you what happens in it:
 *
 *   <div id="certification"></div>
 *   <script src="https://app.billingsoft.net/embed/v1.js"></script>
 *   <script>
 *     BillingSoft.mount(document.getElementById('certification'), {
 *       getSession: () => fetch('/your-endpoint', { method: 'POST' }).then((res) => res.json()),
 *       onEvent: (event) => console.log(event.type, event),
 *     });
 *   </script>
 *
 * `getSession` answers the session's URL, or the object BillingSoft answered ({ url }). The
 * session's `origin` must be the origin of the page that mounts this. Events: `ready`, `resize`
 * ({ height }, already applied), `uploaded`, `progress` ({ process }), `expired` (the session
 * ended: a new one is asked for with `getSession`, and a failure of that is an `error` event).
 */
(function (global) {
  'use strict';

  var PREFIX = 'billingsoft:';
  var INITIAL_HEIGHT = 480;

  function sessionUrl(session) {
    var url = new URL(typeof session === 'string' ? session : session && session.url);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new Error('The session URL must be http(s).');
    }
    return url;
  }

  function mount(container, options) {
    if (!container || typeof options.getSession !== 'function') {
      throw new Error('BillingSoft.mount needs a container element and a getSession function.');
    }
    var frame = null;
    var appOrigin = null;
    var destroyed = false;

    function tell(event) {
      if (typeof options.onEvent === 'function') options.onEvent(event);
    }

    function show(url) {
      // A new element, not a new `src`: a URL that differs only in its fragment would not reload.
      if (frame) frame.remove();
      appOrigin = url.origin;
      frame = document.createElement('iframe');
      frame.title = options.title || 'Certification';
      frame.style.cssText = 'width:100%;border:0;display:block;height:' + INITIAL_HEIGHT + 'px';
      // Scripts and forms, and the frame's own origin, are all it needs; nothing else.
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
      frame.src = url.toString();
      container.appendChild(frame);
    }

    function open() {
      return Promise.resolve()
        .then(options.getSession)
        .then(function (session) {
          if (!destroyed) show(sessionUrl(session));
        })
        .catch(function (error) {
          tell({ type: 'error', error: error });
        });
    }

    function onMessage(event) {
      if (!frame || event.source !== frame.contentWindow || event.origin !== appOrigin) return;
      var data = event.data;
      if (!data || typeof data.type !== 'string' || data.type.indexOf(PREFIX) !== 0) return;
      var message = Object.assign({}, data, { type: data.type.slice(PREFIX.length) });
      if (message.type === 'resize' && typeof message.height === 'number') {
        frame.style.height = Math.ceil(message.height) + 'px';
      }
      tell(message);
      if (message.type === 'expired') open();
    }

    global.addEventListener('message', onMessage);
    open();

    return {
      destroy: function () {
        destroyed = true;
        global.removeEventListener('message', onMessage);
        if (frame) frame.remove();
        frame = null;
      },
    };
  }

  global.BillingSoft = Object.assign(global.BillingSoft || {}, { mount: mount });
})(window);
