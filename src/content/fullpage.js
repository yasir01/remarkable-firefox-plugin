// Content script for full-page capture. The background calls these through scripting.executeScript.
// prepare() changes the page temporarily (hides fixed headers, unsticks sticky ones); restore() undoes it.

// `var` so a second injection into the same tab doesn't fail on a redeclaration.
// eslint-disable-next-line no-unused-vars, no-var
var __rmFullPage = {
  saved: [],
  scrollY: 0,

  measure() {
    const de = document.documentElement;
    const body = document.body;
    return {
      width: de.clientWidth || window.innerWidth,
      height: Math.max(de.scrollHeight, body ? body.scrollHeight : 0, de.clientHeight),
      viewportHeight: window.innerHeight,
      dpr: window.devicePixelRatio || 1,
    };
  },

  async prepare() {
    this.scrollY = window.scrollY;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    // Scroll through the page once so lazy-loaded images and content load. Capped at 40 screens.
    const step = window.innerHeight * 0.9;
    for (let i = 0; i < 40; i++) {
      const before = window.scrollY;
      window.scrollTo({ top: before + step, behavior: "instant" });
      await sleep(120);
      if (window.scrollY === before) break;
    }
    window.scrollTo({ top: 0, behavior: "instant" });
    await sleep(150);

    // Fixed elements would sit on top of the content at one spot; sticky ones would repeat. Hide / unstick.
    for (const el of document.body.querySelectorAll("*")) {
      const pos = getComputedStyle(el).position;
      if (pos === "fixed") {
        this.saved.push([el, "visibility", el.style.getPropertyValue("visibility"), el.style.getPropertyPriority("visibility")]);
        el.style.setProperty("visibility", "hidden", "important");
      } else if (pos === "sticky") {
        this.saved.push([el, "position", el.style.getPropertyValue("position"), el.style.getPropertyPriority("position")]);
        el.style.setProperty("position", "relative", "important");
      }
    }
    await sleep(50);
    return this.measure();
  },

  restore() {
    for (const [el, prop, value, priority] of this.saved) {
      if (value) el.style.setProperty(prop, value, priority);
      else el.style.removeProperty(prop);
    }
    this.saved = [];
    window.scrollTo({ top: this.scrollY, behavior: "instant" });
    return true;
  },
};
