/* CacherNews — cachernews.app interactive enhancements
 * Zero cookies, zero storage persistence, zero third-party network calls.
 */
(function () {
  "use strict";

  document.documentElement.classList.add("js");

  // 1. Live Reading Theme Switcher (Light, Sepia, Dark, OLED)
  var themeButtons = document.querySelectorAll("[data-set-theme]");
  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    themeButtons.forEach(function (btn) {
      btn.setAttribute("aria-pressed", btn.getAttribute("data-set-theme") === theme ? "true" : "false");
    });
  }
  themeButtons.forEach(function (btn) {
    btn.addEventListener("click", function () {
      applyTheme(btn.getAttribute("data-set-theme") || "light");
    });
  });

  // 2. Interactive Top-Bar Status Dot & Connection Sheet Demo
  var statusBtn = document.getElementById("status-trigger");
  var statusPopover = document.getElementById("status-popover");
  var statusClose = document.getElementById("popover-close");
  var offlineSwitch = document.getElementById("offline-switch");
  var statusLabel = document.getElementById("status-label");
  var popoverTitle = document.getElementById("popover-title");
  var popoverSub = document.getElementById("popover-sub");

  function setOfflineDemo(isOffline) {
    document.body.classList.toggle("is-offline", isOffline);
    if (offlineSwitch) offlineSwitch.setAttribute("aria-checked", isOffline ? "true" : "false");
    if (statusLabel) statusLabel.textContent = isOffline ? "Offline" : "Online";
    if (popoverTitle) popoverTitle.textContent = isOffline ? "Manual Offline Mode" : "Online via Wi-Fi";
    if (popoverSub) {
      popoverSub.textContent = isOffline
        ? "Serving cached offline content · Queuing actions"
        : "Live WebView & automatic background caching";
    }
  }

  function closePopover() {
    if (!statusPopover || !statusBtn) return;
    statusPopover.hidden = true;
    statusBtn.setAttribute("aria-expanded", "false");
  }

  if (statusBtn && statusPopover) {
    statusBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      var open = !statusPopover.hidden;
      statusPopover.hidden = open;
      statusBtn.setAttribute("aria-expanded", open ? "false" : "true");
    });
    statusPopover.addEventListener("click", function (e) {
      e.stopPropagation();
    });
    document.addEventListener("click", closePopover);
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closePopover();
    });
  }

  if (statusClose) {
    statusClose.addEventListener("click", closePopover);
  }

  if (offlineSwitch) {
    offlineSwitch.addEventListener("click", function () {
      var next = offlineSwitch.getAttribute("aria-checked") !== "true";
      setOfflineDemo(next);
    });
  }

  // 3. Interactive Screen Explorer
  var tabs = Array.prototype.slice.call(document.querySelectorAll("[data-screen-src]"));
  var previewImg = document.getElementById("explorer-img");
  var previewCaption = document.getElementById("explorer-caption");

  function selectTab(tab) {
    var src = tab.getAttribute("data-screen-src");
    var alt = tab.getAttribute("data-screen-alt") || "";
    var caption = tab.getAttribute("data-screen-caption") || "";
    tabs.forEach(function (t) {
      t.setAttribute("aria-selected", t === tab ? "true" : "false");
    });
    if (previewImg && src) {
      previewImg.src = src;
      previewImg.alt = alt;
    }
    if (previewCaption) {
      previewCaption.textContent = caption;
    }
  }

  tabs.forEach(function (tab, idx) {
    tab.addEventListener("click", function () {
      selectTab(tab);
    });
    tab.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown" || e.key === "ArrowRight") {
        e.preventDefault();
        var next = tabs[(idx + 1) % tabs.length];
        next.focus();
        selectTab(next);
      } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
        e.preventDefault();
        var prev = tabs[(idx - 1 + tabs.length) % tabs.length];
        prev.focus();
        selectTab(prev);
      }
    });
  });

  // 4. Gentle Scroll Reveal
  var reveals = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window && reveals.length > 0) {
    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add("in");
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -24px 0px" }
    );
    reveals.forEach(function (el) {
      io.observe(el);
    });
  } else {
    reveals.forEach(function (el) {
      el.classList.add("in");
    });
  }
})();
