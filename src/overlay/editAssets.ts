/**
 * Edit mode's Insert palette, as it runs in the browser. Spliced into
 * `EDIT_SCRIPT`'s closure after the panel.
 *
 * The bar's Insert opens a palette above the bar of what the page is
 * already made of: its text styles (an h1 like "Pick a plan", a price like
 * "$0") and its components (a plan card, a button, a quote), each shown as
 * a live preview. It is found from the page, never set up: a component is
 * something interactive, something with a component-ish class, or a layer
 * that holds others and appears more than once.
 *
 * The palette is a list and a stage. The list names everything once, in
 * categories worked out from what each thing is (Slides; Headings, Body,
 * Small text; Buttons, Cards, Lists & content, Forms, Navigation, Badges &
 * media; then the plain Basics Insert has always had), and search covers
 * all of it. The stage shows the one in focus at Fit or 100%, big enough
 * to tell a plan card from a featured one, and opens on what is used where
 * the selection is, so the usual next thing is up first.
 *
 * The stage's button adds one by the selection: a component beside its own
 * kind when the selection is inside one. A drag, from the row or the stage,
 * places it where it is let go, with the drop line moving layers already
 * shows. A text style or component is a copy of the page's own element,
 * the same edit Alt-drag makes, so it keeps the page's classes and follows
 * the page's stylesheet; a basic is today's insert. A slide is added after
 * the slide on screen, or replaces that slide's layout, by button only.
 *
 * Whatever is added, the palette closes after it, so the change is in view
 * and selected; Insert opens it again on the same thing.
 *
 * Raw string, like the other chunks: no backtick, and no dollar sign
 * followed by a brace.
 */
export const EDIT_ASSETS = String.raw`
  /* --- the Insert palette ---------------------------------------------- */

  var assetsOpen = false;
  var assetQuery = "";
  /* What the palette was last drawn for, so a refresh redraws only on a change. */
  var assetSig = "";
  /* Ends the drag under way: the drop, from wherever the release lands. */
  var assetDrop = null;
  /* The last page reading, kept for the search box between redraws. */
  var assetList = [];

  var ASSET_CATS = [
    ["Deck", [["slides", "Slides"]]],
    ["Text", [["headings", "Headings"], ["body", "Body"], ["small", "Small text"]]],
    ["Components", [["buttons", "Buttons"], ["cards", "Cards"], ["lists", "Lists & content"], ["forms", "Forms"], ["nav", "Navigation"], ["badges", "Badges & media"]]],
    ["", [["basics", "Basics"]]],
  ];
  var ASSET_NAMES = {};
  ASSET_CATS.forEach(function (g) {
    g[1].forEach(function (c) {
      ASSET_NAMES[c[0]] = c[1];
    });
  });

  /* Never offered: the page's frame, and what holds no look of its own. */
  var NOT_ASSET = {
    HTML: 1, HEAD: 1, BODY: 1, MAIN: 1, HEADER: 1, FOOTER: 1, SECTION: 1, ARTICLE: 1, ASIDE: 1,
    SCRIPT: 1, STYLE: 1, LINK: 1, META: 1, TITLE: 1, TEMPLATE: 1, NOSCRIPT: 1, BR: 1, WBR: 1,
    OPTION: 1, OPTGROUP: 1, SOURCE: 1, TRACK: 1, TBODY: 1, THEAD: 1, TFOOT: 1, TR: 1, TD: 1, TH: 1,
    LI: 1, DT: 1, DD: 1, SUMMARY: 1, LEGEND: 1, PICTURE: 1, svg: 1, SVG: 1, PATH: 1, IFRAME: 1,
  };
  /* Always a component, once on the page. */
  var ASSET_TAGS = { BUTTON: 1, A: 1, INPUT: 1, SELECT: 1, TEXTAREA: 1, UL: 1, OL: 1, DL: 1, DETAILS: 1, NAV: 1, FORM: 1, IMG: 1, HR: 1, LABEL: 1, TABLE: 1, FIGURE: 1 };
  /* Words in these are a component's, not a text style. */
  var NOT_TEXT = { BUTTON: 1, A: 1, LABEL: 1, INPUT: 1, SELECT: 1, TEXTAREA: 1, IMG: 1, HR: 1, OPTION: 1 };
  /* Inline marks a run of text may hold and still be one text layer. */
  var INLINE_MARK = { B: 1, I: 1, EM: 1, STRONG: 1, SMALL: 1, CODE: 1, BR: 1, SUP: 1, SUB: 1, MARK: 1, U: 1, S: 1 };
  var COMPONENT_CLASS = /(^|[\s_-])(badge|avatar|chip|pill|tag|card|tile|tab|toast|alert|banner|btn|button)([\s_-]|$)/i;

  function assetKeyOf(n) {
    // A component named on purpose is its own entry, whatever its tag and classes.
    // An instance is listed with its main, as one entry.
    var named = n.getAttribute && (n.getAttribute("data-component") || n.getAttribute("data-instance-of"));
    if (named) return "component:" + named;
    var cls = classesOf(n);
    return n.tagName.toLowerCase() + (cls ? "." + cls.split(" ").join(".") : "");
  }

  function assetFamily(n) {
    return n.tagName.toLowerCase() + "." + (classesOf(n).split(" ")[0] || "");
  }

  function clip(words, most) {
    words = String(words || "").replace(/\s+/g, " ").trim();
    return words.length > most ? words.slice(0, most - 1) + "…" : words;
  }

  function textLayer(n) {
    if (NOT_TEXT[n.tagName]) return false;
    for (var i = 0; i < n.children.length; i++) if (!INLINE_MARK[n.children[i].tagName]) return false;
    return !!String(n.textContent || "").trim();
  }

  function assetName(n, cls) {
    var t = n.tagName;
    var first = cls.split(" ")[0] || "";
    if (t === "BUTTON" || /(^|[\s_-])btn([\s_-]|$)|button/i.test(cls)) {
      return /primary|cta|main|accent/i.test(cls) ? "Primary button" : /small|sm\b/i.test(cls) ? "Small button" : /ghost|secondary|outline/i.test(cls) ? "Secondary button" : "Button";
    }
    var NAMED = { UL: "List", OL: "Numbered list", DL: "Definitions", INPUT: "Input", SELECT: "Select", TEXTAREA: "Text area", DETAILS: "Disclosure", FIGURE: "Figure", FORM: "Form", NAV: "Navigation", IMG: "Image", HR: "Divider", TABLE: "Table", LABEL: "Label", A: "Link" };
    if (!first) return NAMED[t] || "Group";
    var words = first.replace(/[-_]+/g, " ").replace(/^./, function (c) {
      return c.toUpperCase();
    });
    if (t === "A" && !/link/i.test(words)) return words + " link";
    if (t === "INPUT" || t === "SELECT" || t === "TEXTAREA") return /input|field/i.test(words) ? words : words + " " + NAMED[t].toLowerCase();
    if (/^(plan|card|tile|quote|feature|testimonial|product|item)$/i.test(first) && !/card/i.test(words)) return words + " card";
    return words;
  }

  /* A category for a long list, from what the thing is. */
  function assetCatOf(it) {
    if (it.kind === "basic") return "basics";
    if (it.kind === "style") return /^h\d$/.test(it.tag) || it.size >= 24 ? "headings" : it.size < 14 ? "small" : "body";
    var t = it.el.tagName;
    var cls = it.cls;
    if (t === "BUTTON" || /(^|[\s_-])(btn|button)([\s_-]|$)/i.test(cls)) return "buttons";
    if (/^(INPUT|LABEL|FORM|SELECT|TEXTAREA|FIELDSET)$/.test(t)) return "forms";
    if (t === "NAV" || t === "A") return "nav";
    if (/^(UL|OL|DL|DETAILS|TABLE)$/.test(t)) return "lists";
    if (t === "IMG" || t === "HR" || /badge|avatar|chip|pill|tag/i.test(cls)) return "badges";
    return "cards";
  }

  /*
   * What the page is made of, one entry per look: its tag and classes. The
   * first one in the page stands for the rest; count says how many there
   * are. Script-made layers, ours, and anything hidden are left out.
   */
  /* How many elements carry each stamp, read in one pass. */
  function stampCounts() {
    var stamps = {};
    var stamped = document.body ? document.body.querySelectorAll("[" + ATTR + "]") : [];
    for (var s = 0; s < stamped.length; s++) {
      var sv = stamped[s].getAttribute(ATTR);
      stamps[sv] = (stamps[sv] || 0) + 1;
    }
    return stamps;
  }

  /*
   * Most a list holds. The scan itself reads the whole page; this only
   * bounds the rows, one per distinct look, which a page reaches only when
   * nearly every element has classes of its own.
   */
  var ASSET_MOST = 1000;

  function pageAssets() {
    var counts = {};
    /* By tag and first class, so a featured card is still one of the cards. */
    var families = {};
    var found = [];
    var byKey = {};
    if (document.body && !unavailable && !stale) {
      // A stamp on two elements means a script copied one (see whyNot),
      // counted in one pass rather than asked of the page per element: on a
      // generated deck of 13,000 elements, asking costs seconds.
      var stamps = stampCounts();
      var mine = overlayHost();
      // The slide library's layouts are offered as slides, not taken apart,
      // so the walk never goes into it; nor into our own layers, raw text,
      // or an icon's insides.
      var walker = document.createTreeWalker(document.body, 1, {
        acceptNode: function (n) {
          if (n === mine || RAW[n.tagName] || n.hasAttribute("data-slide-library")) return 2;
          if (n.namespaceURI !== "http://www.w3.org/1999/xhtml") return 2;
          return 1;
        },
      });
      for (var n = walker.nextNode(); n; n = walker.nextNode()) {
        if (NOT_ASSET[n.tagName] && !n.hasAttribute("data-component") && !n.hasAttribute("data-instance-of")) continue;
        var at = n.getAttribute(ATTR);
        if (at === null || at === "" || stamps[at] > 1 || stampOf(n) === null) continue;
        var key = assetKeyOf(n);
        counts[key] = (counts[key] || 0) + 1;
        var fam = assetFamily(n);
        families[fam] = (families[fam] || 0) + 1;
        if (counts[key] === 1) found.push(n);
        // The main stands for its instances, wherever it is in the page.
        else if (n.hasAttribute("data-component")) found[found.indexOf(byKey[key])] = n;
        if (counts[key] === 1 || n.hasAttribute("data-component")) byKey[key] = n;
      }
    }
    var vw = hostWin.innerWidth || 1200;
    var out = [];
    found.forEach(function (n) {
      if (out.length >= ASSET_MOST) return;
      var cs = window.getComputedStyle(n);
      if (cs.display === "none" || cs.visibility === "hidden") return;
      var key = assetKeyOf(n);
      var cls = classesOf(n);
      var it = { key: key, el: n, count: counts[key], cls: cls, tag: n.tagName.toLowerCase() };
      var named = n.getAttribute("data-component") || n.getAttribute("data-instance-of");
      if (named) {
        it.kind = "comp";
        it.name = named;
        var firstText = Array.prototype.filter.call(n.querySelectorAll("*"), textLayer)[0];
        it.text = clip((firstText || n).textContent, 22);
      } else if (
        textLayer(n) &&
        !(n.parentElement && n.parentElement.closest("button, a, label, summary, option")) &&
        // Words with a component's class or role are that component: <span class="btn">Start</span>.
        !COMPONENT_CLASS.test(cls) &&
        n.getAttribute("role") !== "button"
      ) {
        it.kind = "style";
        it.text = clip(n.textContent, 24);
        it.size = parseFloat(cs.fontSize) || 16;
        it.weight = cs.fontWeight;
      } else {
        var holdsLayers = layersIn(n).length > 0;
        var wide = n.getBoundingClientRect().width > vw * 0.85;
        var many = Math.max(counts[key], families[assetFamily(n)] || 0) > 1;
        if (!(ASSET_TAGS[n.tagName] || COMPONENT_CLASS.test(cls) || (many && holdsLayers)) || wide) return;
        it.kind = "comp";
        it.name = assetName(n, cls);
        var first = Array.prototype.filter.call(n.querySelectorAll("*"), textLayer)[0];
        it.text = clip(n.getAttribute("placeholder") || (first || n).textContent, 22);
      }
      it.cat = assetCatOf(it);
      out.push(it);
    });
    // Two components called the same, a plan card and a featured one, are
    // told apart by the classes the second adds: "Plan card, featured".
    var named = {};
    out.forEach(function (it) {
      if (it.kind === "comp") (named[it.name] = named[it.name] || []).push(it);
    });
    Object.keys(named).forEach(function (name) {
      if (named[name].length < 2) return;
      named[name].forEach(function (it) {
        var extra = it.cls.split(" ").slice(1).join(" ").replace(/[-_]+/g, " ");
        if (extra) it.name = name + ", " + extra;
      });
    });
    var basics = MORE.map(function (kind) {
      return { kind: "basic", key: "basic-" + kind, insert: kind, name: INSERTS[kind].label, note: lookNote(kind), cat: "basics" };
    });
    return deckLayouts().concat(out, basics);
  }

  /*
   * A deck's slides, as layouts to add another of: a blank slide, then the
   * layouts of the page's slide library, then one entry per layout the deck
   * already uses that the library does not.
   *
   * A layout is named and grouped by the label the deck gives it, its
   * data-layout (or data-template, data-slide-layout), so every "Title"
   * slide is one entry called Title however its words are arranged. A slide
   * with no label falls back to the shape of its layers, the same kinds in
   * the same order, so six unlabelled slides that are titles, headings and
   * heading-and-list read as those three.
   *
   * The library is a hidden element marked data-slide-library whose
   * children are one example of each layout. It comes first because the
   * author put it there on purpose, and its example stands for its layout
   * even where a slide of the deck has the same label. After it, the slide
   * on screen stands for its own layout, then the first of the rest. Hidden
   * slides are what this is for, so nothing here is skipped for being
   * hidden, as the rest of the list is.
   */
  var SLIDE_PART = { H1: "Heading", H2: "Heading", H3: "Heading", H4: "Heading", H5: "Heading", H6: "Heading", P: "Text", UL: "List", OL: "List", DL: "List", IMG: "Image", FIGURE: "Image", PICTURE: "Image", TABLE: "Table", BLOCKQUOTE: "Quote", PRE: "Code" };
  var SLIDE_LAYOUT_ATTRS = ["data-layout", "data-template", "data-slide-layout"];
  /*
   * The optional names a deck may give its library's layouts and its
   * component shelf. Each has the obvious other spellings, so a deck from
   * another tool that means the same thing gets the same list. The first
   * one present wins.
   */
  var SLIDE_GROUP_ATTRS = ["data-tpl-group", "data-group", "data-chapter", "data-section"];
  var SLIDE_DENSITY_ATTRS = ["data-density", "data-tpl-density"];
  var SHELF_SELECTOR = "[data-shelf], [data-component-shelf]";

  /* The first of these attributes it has a value for, trimmed, or "". */
  function firstAttr(n, names) {
    for (var i = 0; i < names.length; i++) {
      var value = String(n.getAttribute(names[i]) || "").trim();
      if (value) return value;
    }
    return "";
  }

  function slideParts(n) {
    var parts = [];
    for (var i = 0; i < n.children.length; i++) {
      var k = n.children[i];
      if (RAW[k.tagName] || ours(k)) continue;
      var word = SLIDE_PART[k.tagName] || "Block";
      if (parts[parts.length - 1] !== word) parts.push(word);
    }
    return parts;
  }

  /* The deck's own name for a slide's layout, or "". */
  function slideLabel(n) {
    for (var i = 0; i < SLIDE_LAYOUT_ATTRS.length; i++) {
      var value = String(n.getAttribute(SLIDE_LAYOUT_ATTRS[i]) || "").trim();
      if (value) return value;
    }
    return "";
  }

  /* "two-column" as "Two column"; "Title" stays as written. */
  function layoutName(label) {
    return label.replace(/[-_]+/g, " ").replace(/\s+/g, " ").replace(/^./, function (c) {
      return c.toUpperCase();
    });
  }

  /* The layouts in the page's slide libraries, in the page's order. */
  function libraryLayouts() {
    var out = [];
    var libs = document.querySelectorAll("[data-slide-library]");
    for (var i = 0; i < libs.length; i++) {
      if (ours(libs[i])) continue;
      for (var j = 0; j < libs[i].children.length; j++) {
        var k = libs[i].children[j];
        if (!RAW[k.tagName] && !ours(k)) out.push(k);
      }
    }
    return out;
  }

  function deckLayouts() {
    var deck = typeof currentDeck === "function" ? currentDeck(true) : null;
    if (!deck || stampOf(deck.shown) === null) return [];
    var out = [{ kind: "slide", key: "slide-blank", blank: true, name: "Blank slide", note: "a heading to type", cat: "slides", count: 0 }];
    var bySig = {};
    var stamps = stampCounts();
    var add = function (m, fromLibrary) {
      // whyNot's rule, with the page's stamps counted once for every slide.
      if (stampOf(m) === null || unavailable || stale || stamps[m.getAttribute(ATTR)] > 1) return;
      var tag = slideLabel(m);
      var sig = tag ? "layout:" + tag.toLowerCase() : slideParts(m).join(" + ") || "Empty";
      var it = bySig[sig];
      if (!it) {
        var first = m.querySelector("h1, h2, h3, h4, h5, h6, p, li");
        it = bySig[sig] = {
          kind: "slide", key: "slide-" + sig, el: m, name: tag ? layoutName(tag) : sig,
          text: first ? clip(first.textContent, 22) : "", count: 0, cat: "slides", deck: deck, library: fromLibrary,
          sig: sig,
          group: firstAttr(m, SLIDE_GROUP_ATTRS),
          density: firstAttr(m, SLIDE_DENSITY_ATTRS),
        };
        out.push(it);
      }
      if (!fromLibrary) it.count++;
    };
    libraryLayouts().forEach(function (m) {
      add(m, true);
    });
    [deck.shown].concat(deck.members.filter(function (m) {
      return m !== deck.shown;
    })).forEach(function (m) {
      add(m, false);
    });
    return out;
  }

  /* The card's small print: how many of it the deck has, and where it is from. */
  function slideNote(it) {
    if (it.blank) return it.note;
    if (!it.library) return "×" + it.count;
    return it.count ? "library · ×" + it.count : "library";
  }

  /*
   * Where the selection is, in the terms of the list: the nearest component
   * it sits in (its plan card), or else the layer that holds it.
   */
  function assetHere(list) {
    if (!selected || !selected.isConnected) return null;
    var byKey = {};
    list.forEach(function (it) {
      byKey[it.key] = it;
    });
    for (var a = selected; a && !isRoot(a); a = a.parentElement) {
      var it = byKey[assetKeyOf(a)];
      if (it && it.kind === "comp" && layersIn(a).length) return { el: a, name: it.name };
    }
    var box = layersIn(selected).length && !retypable(selected) ? selected : elementOf(selected.parentElement);
    if (!box || isRoot(box)) return null;
    return { el: box, name: classesOf(box) ? assetName(box, classesOf(box)) : label(box) };
  }

  /* What is already used inside it, in the page's order. */
  function assetsIn(here, list) {
    var byKey = {};
    list.forEach(function (it) {
      if (it.kind !== "basic") byKey[it.key] = it;
    });
    var out = [];
    var seen = {};
    seen[assetKeyOf(here.el)] = 1;
    Array.prototype.forEach.call(here.el.getElementsByTagName("*"), function (n) {
      var key = assetKeyOf(n);
      if (seen[key] || !byKey[key]) return;
      seen[key] = 1;
      out.push(byKey[key]);
    });
    return out.slice(0, 24);
  }

  function assetWhat(it) {
    if (it.kind === "slide") return it.blank ? "a blank slide" : "a slide like “" + (it.text || it.name) + "”";
    if (it.kind === "style") return "text like “" + it.text + "”";
    if (it.kind === "comp") return "a " + it.name.toLowerCase().replace(/, (.*)$/, " ($1)") + (it.text ? " like “" + it.text + "”" : "");
    return "a" + (/^[aeiou]/.test(INSERTS[it.insert].what) ? "n " : " ") + INSERTS[it.insert].what;
  }

  /* --- previews: a copy of the real thing, in its computed look ---------- */

  var PREVIEW_PROPS = [
    "display", "flex-direction", "flex-wrap", "align-items", "justify-content", "gap", "row-gap", "column-gap",
    "grid-template-columns", "grid-template-rows", "box-sizing", "width", "height",
    "padding-top", "padding-right", "padding-bottom", "padding-left",
    "margin-top", "margin-right", "margin-bottom", "margin-left",
    "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
    "border-top-style", "border-right-style", "border-bottom-style", "border-left-style",
    "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
    "border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius",
    "background-color", "color", "font-family", "font-size", "font-weight", "font-style", "line-height",
    "letter-spacing", "text-align", "text-transform", "text-decoration-line", "white-space", "list-style-type",
    "list-style-position", "box-shadow", "opacity", "object-fit", "vertical-align", "overflow",
  ];
  var DROP_IN_PREVIEW = /^(SCRIPT|STYLE|LINK|IFRAME|OBJECT|EMBED|VIDEO|AUDIO|CANVAS|TEMPLATE|NOSCRIPT|META)$/;
  var previews = null;
  var previewsAt = -1;

  /*
   * The element rebuilt with nothing of its own but its words and its look:
   * no classes, ids, links or handlers, so it is inert in the overlay and
   * the overlay's styles cannot reach it.
   */
  function snapshot(n, budget) {
    if (n.nodeType === 3) return document.createTextNode(n.nodeValue);
    if (n.nodeType !== 1 || ours(n) || DROP_IN_PREVIEW.test(n.tagName) || budget.left-- <= 0) return null;
    var c;
    if (n.namespaceURI && n.namespaceURI !== "http://www.w3.org/1999/xhtml") {
      // An icon: kept whole, at its size. Its handlers go.
      c = n.cloneNode(true);
      Array.prototype.forEach.call([c].concat(Array.prototype.slice.call(c.querySelectorAll("*"))), function (x) {
        Array.prototype.slice.call(x.attributes).forEach(function (a) {
          if (/^on/i.test(a.name) || /href$/i.test(a.name)) x.removeAttribute(a.name);
        });
      });
    } else {
      c = document.createElement(/^(A|BUTTON|LABEL|FORM|DETAILS|SUMMARY|SELECT|TEXTAREA)$/.test(n.tagName) ? "div" : n.tagName);
      if (n.tagName === "IMG") {
        c.setAttribute("src", n.currentSrc || n.src || "");
        c.setAttribute("alt", "");
      }
      if (n.tagName === "INPUT") {
        var type = String(n.getAttribute("type") || "text").toLowerCase();
        c.setAttribute("type", /^(checkbox|radio|range|color)$/.test(type) ? type : "text");
        if (n.getAttribute("placeholder")) c.setAttribute("placeholder", n.getAttribute("placeholder"));
        if (n.checked) c.setAttribute("checked", "");
        c.setAttribute("tabindex", "-1");
      }
      if (n.tagName === "DETAILS" && n.open) c.setAttribute("data-open", "");
    }
    var cs = window.getComputedStyle(n);
    // One write of the whole look, not one per property: a slide's preview
    // is 160 elements of 70 properties each.
    var look = "";
    PREVIEW_PROPS.forEach(function (p) {
      var v = cs.getPropertyValue(p);
      if (v) look += p + ":" + v + ";";
    });
    c.style.cssText = look;
    if (n.tagName === "SUMMARY") c.style.setProperty("display", "block");
    if (c.namespaceURI === "http://www.w3.org/1999/xhtml") {
      for (var k = n.firstChild; k; k = k.nextSibling) {
        if (n.tagName === "DETAILS" && !n.open && k.nodeType === 1 && k.tagName !== "SUMMARY") continue;
        var made = snapshot(k, budget);
        if (made) c.appendChild(made);
      }
    }
    return c;
  }

  /* A preview fitted into w by h: drawn once per page state, then copied. */
  function previewOf(it, w, h) {
    var box = el("div", "ed-as-pv");
    box.setAttribute("inert", "");
    box.setAttribute("aria-hidden", "true");
    if (it.kind === "basic" || (it.kind === "slide" && it.blank)) {
      box.innerHTML = icon(it.kind === "slide" ? "slide" : INSERTS[it.insert].icon, 22);
      return box;
    }
    if (previewsAt !== log.length || !previews) {
      previews = typeof Map !== "undefined" ? new Map() : null;
      previewsAt = log.length;
    }
    var made = previews && previews.get(it.el);
    if (!made) {
      made = whileShown([it], function () {
        return drawPreview(it);
      });
      if (made && previews) previews.set(it.el, made);
    }
    if (!made) return box;
    var copy = made.cloneNode(true);
    var width = parseFloat(copy.getAttribute("data-w")) || 0;
    var height = parseFloat(copy.getAttribute("data-h")) || 0;
    if (width && height) copy.style.setProperty("zoom", String(Math.min(1, (w - 12) / width, (h - 10) / height)));
    box.appendChild(copy);
    return box;
  }

  /*
   * Runs fn with every element hidden above or at the given ones shown for
   * the moment, off screen, and puts them back as they were before
   * anything is painted.
   *
   * A component on the deck's display:none shelf, or on a slide not on
   * screen, has no box: no size to fit a preview to, and computed widths of
   * "auto" that a copy then stretches to the stage. Shown off screen it has
   * its real size, in its real place in the page's styles. A hidden slide,
   * or something of its tag holding the component, is shown the way the
   * slide on screen is (its display and width); anything else as a block.
   * The outermost hidden one is taken out of the flow, off screen and
   * invisible, so nothing on the page moves.
   */
  function whileShown(items, fn) {
    var deck = typeof currentDeck === "function" ? currentDeck(false) : null;
    var up = deck && deck.shown;
    var upStyle = up ? window.getComputedStyle(up) : null;
    var upBox = up ? up.getBoundingClientRect() : null;
    var changed = [];
    var outers = [];
    items.forEach(function (it) {
      var n = it.el;
      if (!n || !n.isConnected || n.getClientRects().length) return;
      var outer = null;
      for (var a = n; a && !isRoot(a); a = a.parentElement) {
        // Shown already for another: what is above it is taken care of.
        if (changed.some(function (c) { return c.el === a; })) {
          outer = null;
          break;
        }
        if (window.getComputedStyle(a).display !== "none") continue;
        var slideLike = up && a.tagName === up.tagName && a !== up;
        changed.push({ el: a, style: a.getAttribute("style"), display: slideLike ? upStyle.display : "block" });
        outer = a;
      }
      if (outer) outers.push(outer);
    });
    if (!changed.length) return fn();
    var width = upBox && upBox.width ? upBox.width : hostWin.innerWidth || 1200;
    var height = upBox && upBox.height ? upBox.height : 0;
    quiet(function () {
      changed.forEach(function (c) {
        c.el.style.setProperty("display", c.display, "important");
      });
      outers.forEach(function (o) {
        o.style.setProperty("position", "absolute", "important");
        o.style.setProperty("left", "-100000px", "important");
        o.style.setProperty("top", "0", "important");
        o.style.setProperty("visibility", "hidden", "important");
        o.style.setProperty("width", width + "px", "important");
        if (height && up && o.tagName === up.tagName) o.style.setProperty("height", height + "px", "important");
      });
    });
    try {
      return fn();
    } finally {
      quiet(function () {
        changed.forEach(function (c) {
          if (c.style === null) c.el.removeAttribute("style");
          else c.el.setAttribute("style", c.style);
        });
      });
    }
  }

  /*
   * The previews a list of rows will draw, made together: everything hidden
   * that they need is shown once for all of them, not once for each.
   */
  function warmPreviews(items) {
    if (previewsAt !== log.length || !previews) {
      previews = typeof Map !== "undefined" ? new Map() : null;
      previewsAt = log.length;
    }
    if (!previews) return;
    var need = items.filter(function (it) {
      return it.el && (it.kind === "comp" || it.kind === "slide") && !it.blank && !previews.has(it.el);
    });
    if (!need.length) return;
    whileShown(need, function () {
      need.forEach(function (it) {
        var made = drawPreview(it);
        if (made) previews.set(it.el, made);
      });
    });
  }

  /* The preview of one, measured: a copy in its computed look, its size on it. */
  function drawPreview(it) {
    var made = snapshot(it.el, { left: 160 });
    if (!made) return null;
    made.style.setProperty("margin", "0");
    made.style.setProperty("flex", "none");
    made.style.setProperty("max-width", "none");
    var r = it.el.getBoundingClientRect();
    if (it.kind === "slide") {
      // A hidden slide has its words and look but no box of its own: it
      // borrows the box and display of the slide on screen, which it
      // would have once shown.
      var up = it.deck.shown;
      r = up.getBoundingClientRect();
      made.style.setProperty("display", window.getComputedStyle(up).display);
      made.style.setProperty("width", r.width + "px");
      made.style.setProperty("height", r.height + "px");
      made.style.setProperty("visibility", "visible");
      made.style.setProperty("opacity", "1");
      var bg = window.getComputedStyle(up.parentElement || document.body).backgroundColor;
      var pageBg = window.getComputedStyle(document.body).backgroundColor;
      if (made.style.getPropertyValue("background-color") === "rgba(0, 0, 0, 0)") {
        made.style.setProperty("background-color", bg !== "rgba(0, 0, 0, 0)" ? bg : pageBg);
      }
    }
    if (it.kind === "style") {
      var range = document.createRange ? document.createRange() : null;
      if (range && range.getBoundingClientRect) {
        range.selectNodeContents(it.el);
        var words = range.getBoundingClientRect();
        if (words.width) r = words;
      }
      made.style.setProperty("width", "max-content");
      made.style.setProperty("height", "auto");
      made.style.setProperty("white-space", "nowrap");
    }
    var rw = r.width || 0;
    var rh = r.height || 0;
    if (!rw || !rh) {
      // Still no box (shown by a script, or the page is not laid out):
      // its computed size where that is a length, so Fit still fits.
      var cs = window.getComputedStyle(it.el);
      rw = rw || parseFloat(cs.width) || 0;
      rh = rh || parseFloat(cs.height) || 0;
    }
    made.setAttribute("data-w", String(rw));
    made.setAttribute("data-h", String(rh));
    return made;
  }

  /* --- the palette ----------------------------------------------------- */

  function openAssets() {
    if (!ui || busy || unavailable || stale) return;
    if (editing) commitText();
    if (describing) closeDescribe();
    if (placing) stopPlacing();
    closeMenus();
    assetsOpen = true;
    assetQuery = "";
    assetList = pageAssets();
    assetSig = "";
    refresh();
    var search = ui.assets && ui.assets.querySelector(".ed-as-search");
    if (search) search.focus();
  }

  function closeAssets() {
    if (!assetsOpen) return;
    assetsOpen = false;
    if (ui && ui.assets) ui.assets.hidden = true;
    refresh();
  }

  function toggleAssets() {
    if (assetsOpen) closeAssets();
    else openAssets();
  }

  /* From refresh: redrawn when what it shows would change. */
  function syncAssets() {
    if (!ui) return;
    if (!assetsOpen) {
      if (ui.assets) ui.assets.hidden = true;
      return;
    }
    var sig = [selected ? label(selected) + ":" + stampOf(selected) : "", slideOnScreen(), log.length, unavailable || stale ? 1 : 0].join("|");
    if (sig === assetSig && ui.assets && !ui.assets.hidden) return;
    assetSig = sig;
    renderAssets();
  }

  /*
   * The palette is a list and a stage. The list names everything the page
   * is made of, grouped by what it is; the stage shows the one in focus
   * large enough to tell it from its neighbours, at Fit or at 100%, with
   * what to do with it underneath. Hover or the arrow keys move the focus;
   * a click on a row keeps it there. A component, text style or basic is
   * dragged onto the page from its row or from the stage, or added by the
   * selection with the stage's button. A slide is added after the slide on
   * screen, or given to it as its layout, with the stage's two buttons: its
   * place is in the deck's order, so it is never dragged.
   *
   * Each thing is listed once. The bar's Add slide is the blank slide, so
   * the list has no blank slide of its own.
   */
  var assetFocus = "";
  var assetZoom = "fit";

  function renderAssets() {
    if (!ui.assets) {
      ui.assets = el("div", "ed-assets");
      ui.assets.setAttribute("role", "dialog");
      ui.assets.setAttribute("aria-label", "Insert");
      ui.assets.addEventListener("keydown", function (event) {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          closeAssets();
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          moveAssetFocus(event.key === "ArrowDown" ? 1 : -1);
        } else if (event.key === "Enter" && event.target && event.target.classList && event.target.classList.contains("ed-as-search")) {
          event.preventDefault();
          var it = focusedAsset();
          if (it) useAsset(it, "add");
        }
      });
      host.wrap.appendChild(ui.assets);
    }
    var box = ui.assets;
    var keep = box.querySelector(".ed-as-search");
    var hadFocus = keep && box.getRootNode && box.getRootNode().activeElement === keep;
    box.textContent = "";
    box.hidden = false;
    assetList = pageAssets().filter(function (it) {
      return !it.blank;
    });
    assetBig = assetList.filter(function (it) { return it.kind !== "basic"; }).length > ASSET_FOLD_AT;
    if (!assetList.some(function (it) { return it.key === assetFocus; })) {
      // What is used here first, from the groups that are open. On a long
      // page, the group that holds it is the one left open.
      var here = assetHere(assetList);
      var inHereAll = here ? assetsIn(here, assetList) : [];
      var lead = inHereAll[0] || shownAssets()[0];
      assetOpenId = lead ? assetFold(lead) : "";
      var inHere = inHereAll.filter(assetListed);
      var first = inHere[0] || listedAssets()[0] || shownAssets()[0];
      assetFocus = first ? first.key : "";
    }

    var side = el("div", "ed-as-side");
    var find = node("label", "ed-as-find", icon("search", 13));
    var search = el("input", "ed-as-search");
    search.type = "search";
    search.placeholder = "Search " + assetList.length + " on this page";
    search.setAttribute("aria-label", "Search this page's slides, text styles and components");
    search.value = assetQuery;
    search.addEventListener("input", function () {
      assetQuery = search.value;
      var shown = shownAssets();
      if (shown.length && !shown.some(function (it) { return it.key === assetFocus; })) assetFocus = shown[0].key;
      fillList();
      drawStage();
    });
    find.appendChild(search);
    side.appendChild(find);
    var list = el("div", "ed-as-list");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "On this page");
    side.appendChild(list);
    box.appendChild(side);

    var stage = el("div", "ed-as-stage");
    box.appendChild(stage);
    ui.assetList = list;
    ui.assetStage = stage;
    fillList();
    drawStage();
    if (hadFocus) {
      search.focus();
      try {
        search.setSelectionRange(search.value.length, search.value.length);
      } catch (e) {}
    }
    placeBar();
  }

  /* What the search leaves, in the list's order. */
  function shownAssets() {
    var q = assetQuery.trim().toLowerCase();
    var out = [];
    ASSET_CATS.forEach(function (group) {
      group[1].forEach(function (c) {
        var these = assetList.filter(function (it) {
          if (it.cat !== c[0]) return false;
          var words = [it.name || "", it.text || "", it.key, ASSET_NAMES[it.cat], it.group || "", it.density || ""].join(" ");
          return !q || words.toLowerCase().indexOf(q) >= 0;
        });
        // A library's chapters, each together, in the order the page first
        // has them; slides of no chapter first, as before there were any.
        var order = [];
        these.forEach(function (it) {
          if (order.indexOf(it.group || "") < 0) order.push(it.group || "");
        });
        if (order.indexOf("") > 0) order.unshift(order.splice(order.indexOf(""), 1)[0]);
        order.forEach(function (g) {
          these.forEach(function (it) {
            if ((it.group || "") === g) out.push(it);
          });
        });
      });
    });
    return out;
  }

  /*
   * The heading a row is under: its category, or for a library layout
   * with a data-tpl-group, that chapter of the Slides.
   */
  function assetFold(it) {
    return "insert:" + it.cat + (it.group ? ":" + it.group : "");
  }

  function assetFoldName(it) {
    return it.group ? ASSET_NAMES[it.cat] + " · " + it.group : ASSET_NAMES[it.cat];
  }

  /*
   * Long pages start folded. Past ASSET_FOLD_AT things to insert, every
   * group the user has not opened or closed themselves starts closed, but
   * the one holding what the palette opened on; the headings and their
   * counts are then the page's table of contents. A group opened or closed
   * by hand stays that way, as every fold in the panel does.
   */
  var ASSET_FOLD_AT = 60;
  var assetBig = false;
  var assetOpenId = "";

  function assetFoldsClosed(id) {
    return assetBig && id !== assetOpenId;
  }

  function assetFolded(id) {
    return folded[id] !== undefined ? !!folded[id] : assetFoldsClosed(id);
  }

  /* Whether its row is in the list: its group is open, or a search is typed. */
  function assetListed(it) {
    return !!assetQuery.trim() || !assetFolded(assetFold(it));
  }

  /* What the arrow keys move through: the search's rows, less folded groups. */
  function listedAssets() {
    return shownAssets().filter(assetListed);
  }

  function focusedAsset() {
    for (var i = 0; i < assetList.length; i++) if (assetList[i].key === assetFocus) return assetList[i];
    return null;
  }

  function focusAsset(it) {
    if (!it || it.key === assetFocus) return;
    assetFocus = it.key;
    markList();
    drawStage();
  }

  function moveAssetFocus(step) {
    var shown = listedAssets();
    var at = -1;
    for (var i = 0; i < shown.length; i++) if (shown[i].key === assetFocus) at = i;
    var to = shown[Math.max(0, Math.min(shown.length - 1, at + step))];
    focusAsset(to);
    var row = ui.assetList && to && ui.assetList.querySelector('[data-key="' + cssEscape(to.key) + '"]');
    if (row && row.scrollIntoView) row.scrollIntoView({ block: "nearest" });
  }

  function cssEscape(s) {
    return String(s).replace(/["\\]/g, "\\$&");
  }

  /* The list: one row per thing, under what kind of thing it is. */
  function fillList() {
    var list = ui.assetList;
    list.textContent = "";
    var shown = shownAssets();
    if (!shown.length) {
      list.appendChild(el("div", "ed-as-empty", "Nothing matches. Try a tag or class, like h2 or card."));
      return;
    }
    var searching = !!assetQuery.trim();
    var counts = {};
    var cats = [];
    shown.forEach(function (it) {
      var id = assetFold(it);
      if (!counts[id]) cats.push(id);
      counts[id] = (counts[id] || 0) + 1;
    });
    var later = [];
    var cat = "";
    var g = null;
    shown.forEach(function (it) {
      var id = assetFold(it);
      if (id !== cat) {
        cat = id;
        var name = assetFoldName(it);
        g = el("div", "ed-as-cat");
        g.setAttribute("data-group", id);
        g.setAttribute("role", "group");
        g.setAttribute("aria-label", name);
        g.appendChild(foldHead("ed-as-group", id, name, counts[id], searching, cats, function (at, focus) {
          fillList();
          keepFoldInView(ui.assetList, at, 0, focus);
        }, assetFoldsClosed(id)));
        list.appendChild(g);
      }
      if (!assetListed(it)) return;
      var row = el("button", "ed-as-item");
      row.type = "button";
      row.setAttribute("role", "option");
      row.setAttribute("data-key", it.key);
      var sw = el("span", "ed-as-sw");
      if (it.kind === "style") {
        // Words this small can't be read: the style's face and colour on
        // the page's own ground say more.
        var cs = window.getComputedStyle(it.el);
        var aa = el("span", "ed-as-aa", "Aa");
        aa.style.fontFamily = cs.fontFamily;
        aa.style.fontWeight = cs.fontWeight;
        aa.style.fontStyle = cs.fontStyle;
        aa.style.color = cs.color;
        sw.style.background = stageBackground(it);
        sw.appendChild(aa);
      } else {
        // On what it sits on, or on a ground it can be seen on.
        if (it.kind === "comp") sw.style.background = stageBackground(it);
        if (hasPreview(it)) sw.appendChild(previewOf(it, 40, 26));
        else later.push([sw, it]);
      }
      row.appendChild(sw);
      row.appendChild(el("span", "ed-as-name", it.kind === "style" ? "“" + it.text + "”" : it.name));
      if (it.density) row.appendChild(el("small", "ed-as-density", it.density));
      var count = it.kind === "basic" ? "" : it.kind === "slide" ? slideNote(it) : "×" + it.count;
      if (count) row.appendChild(el("small", null, count));
      row.title = it.kind === "slide"
        ? "Show this layout; add it or give it to the slide on screen from below"
        : "Show it; drag it onto the page, or double-click to add it by the selection";
      row.addEventListener("pointerenter", function () {
        focusAsset(it);
      });
      row.addEventListener("focus", function () {
        focusAsset(it);
      });
      row.addEventListener("click", function (event) {
        event.stopPropagation();
        if (row.hasAttribute("data-dragged")) {
          row.removeAttribute("data-dragged");
          return;
        }
        focusAsset(it);
      });
      row.addEventListener("dblclick", function (event) {
        event.stopPropagation();
        useAsset(it, "add");
      });
      if (it.kind !== "slide") {
        row.addEventListener("pointerdown", function (event) {
          startAssetDrag(event, it, row);
        });
      }
      g.appendChild(row);
    });
    markList();
    drawSwatches(later);
  }

  function hasPreview(it) {
    return it.kind === "basic" || it.blank || (previews && previewsAt === log.length && previews.has(it.el));
  }

  /*
   * Row previews as their rows come into view, those in view together: a
   * deck's library is dozens of slides of a hundred elements each, and
   * copying every one of them as the palette opens is most of its opening.
   * With no IntersectionObserver, a few at a time once the list is up.
   */
  var swatchWatch = null;
  function drawSwatches(pending) {
    if (swatchWatch) {
      swatchWatch.disconnect();
      swatchWatch = null;
    }
    if (!pending.length) return;
    var byRow = typeof Map !== "undefined" ? new Map() : null;
    var fill = function (batch) {
      batch = batch.filter(function (p) {
        return p[0].isConnected && !p[0].firstChild;
      });
      if (!batch.length) return;
      warmPreviews(batch.map(function (p) { return p[1]; }));
      batch.forEach(function (p) {
        p[0].appendChild(previewOf(p[1], 40, 26));
      });
    };
    var IO = hostWin.IntersectionObserver || window.IntersectionObserver;
    if (IO && byRow && ui.assetList) {
      swatchWatch = new IO(function (entries) {
        var batch = [];
        entries.forEach(function (e) {
          if (!e.isIntersecting) return;
          var p = byRow.get(e.target);
          if (p) batch.push(p);
          swatchWatch && swatchWatch.unobserve(e.target);
        });
        fill(batch);
      }, { root: ui.assetList, rootMargin: "120px 0px" });
      pending.forEach(function (p) {
        byRow.set(p[0], p);
        swatchWatch.observe(p[0]);
      });
      return;
    }
    var at = 0;
    var next = function () {
      if (at >= pending.length || !pending[0][0].isConnected) return;
      fill(pending.slice(at, at + 12));
      at += 12;
      setTimeout(next, 0);
    };
    setTimeout(next, 0);
  }

  function markList() {
    if (!ui.assetList) return;
    Array.prototype.forEach.call(ui.assetList.querySelectorAll(".ed-as-item"), function (row) {
      var on = row.getAttribute("data-key") === assetFocus;
      row.toggleAttribute("data-on", on);
      row.setAttribute("aria-selected", on ? "true" : "false");
    });
  }

  /* The slide on screen, by number: what Add after and Replace act on. */
  function slideOnScreen() {
    var deck = typeof currentDeck === "function" ? currentDeck(false) : null;
    return deck ? deck.members.indexOf(deck.shown) + 1 : 0;
  }

  /* The stage: the thing in focus, what it is, and what can be done with it. */
  function drawStage() {
    var stage = ui.assetStage;
    if (!stage) return;
    stage.textContent = "";
    var it = focusedAsset();
    var head = el("div", "ed-as-head");
    head.appendChild(el("b", "ed-as-title", it ? it.name || "Text like “" + it.text + "”" : "Insert"));
    if (it && it.kind !== "basic") head.appendChild(el("code", "ed-as-key", it.kind === "slide" ? label(it.el) : it.key));
    head.appendChild(el("span", "ed-as-spacer"));
    var canvas = el("div", "ed-as-canvas");
    var zoomed = null;
    if (it && it.kind !== "basic") {
      var seg = el("div", "ed-as-zoom");
      [["fit", "Fit"], ["full", "100%"]].forEach(function (z) {
        var b = el("button", null, z[1]);
        b.type = "button";
        b.toggleAttribute("data-on", assetZoom === z[0]);
        b.title = z[0] === "fit" ? "Fit it in the stage" : "At its size on the page";
        b.addEventListener("click", function (event) {
          event.stopPropagation();
          assetZoom = z[0];
          drawStage();
        });
        if (z[0] === "fit") zoomed = b;
        seg.appendChild(b);
      });
      head.appendChild(seg);
      var tone = el("button", "ed-as-tone");
      tone.type = "button";
      var TONES = { auto: ["Auto", "Ground: what it sits on on the page, or one its words show on. Click for Light."], light: ["Light", "Ground: light. Click for Dark."], dark: ["Dark", "Ground: dark. Click for Auto."] };
      tone.innerHTML = icon("tone", 12);
      tone.appendChild(el("span", null, TONES[assetTone][0]));
      tone.title = TONES[assetTone][1];
      tone.setAttribute("aria-label", "Stage ground: " + TONES[assetTone][0]);
      tone.addEventListener("click", function (event) {
        event.stopPropagation();
        assetTone = assetTone === "auto" ? "light" : assetTone === "light" ? "dark" : "auto";
        drawStage();
      });
      head.appendChild(tone);
    }
    var close = el("button", "ed-as-close");
    close.type = "button";
    close.title = "Close (Esc)";
    close.setAttribute("aria-label", "Close Insert");
    close.innerHTML = icon("close", 14);
    close.addEventListener("click", function (event) {
      event.stopPropagation();
      closeAssets();
    });
    head.appendChild(close);
    stage.appendChild(head);
    stage.appendChild(canvas);
    var foot = el("div", "ed-as-foot");
    stage.appendChild(foot);
    if (!it) {
      canvas.appendChild(el("span", "ed-as-note", "Nothing on this page to insert yet."));
      return;
    }

    canvas.style.background = it.kind === "basic" ? "" : stageBackground(it);
    if (it.kind === "basic") {
      var big = el("div", "ed-as-pv ed-as-basic");
      big.innerHTML = icon(INSERTS[it.insert].icon, 28);
      big.appendChild(el("span", null, it.note));
      canvas.appendChild(big);
    } else {
      // Measured once the stage is laid out, so Fit knows its room.
      var w = canvas.clientWidth || 560;
      var h = canvas.clientHeight || 240;
      var pv = previewOf(it, assetZoom === "full" ? 100000 : w - 24, assetZoom === "full" ? 100000 : h - 24);
      pv.classList.add("ed-as-big");
      canvas.appendChild(pv);
      var shown = pv.firstChild && parseFloat(pv.firstChild.style.zoom || "1");
      if (zoomed && shown && shown < 0.995) zoomed.textContent = "Fit · " + Math.round(shown * 100) + "%";
      var dw = pv.firstChild && parseFloat(pv.firstChild.getAttribute("data-w"));
      var dh = pv.firstChild && parseFloat(pv.firstChild.getAttribute("data-h"));
      var facts = stageFacts(it, dw && dh ? [dw, dh] : null);
      if (facts) stage.insertBefore(facts, foot);
    }
    if (it.kind !== "slide") {
      canvas.title = "Drag onto the page";
      canvas.classList.add("ed-as-grab");
      canvas.addEventListener("pointerdown", function (event) {
        startAssetDrag(event, it, canvas);
      });
    }

    var note = el("span", "ed-as-note");
    foot.appendChild(note);
    if (it.kind === "slide") {
      var n = slideOnScreen();
      note.textContent = "Replace keeps every word.";
      var add = el("button", "ed-as-do ed-as-primary", "Add after slide " + n);
      add.type = "button";
      add.addEventListener("click", function (event) {
        event.stopPropagation();
        useAsset(it, "add");
      });
      var swap = el("button", "ed-as-do", "Replace slide " + n);
      swap.type = "button";
      swap.title = "Give slide " + n + " this layout. Its words move into the layout's places; any with no place go at the end.";
      swap.addEventListener("click", function (event) {
        event.stopPropagation();
        useAsset(it, "replace");
      });
      foot.appendChild(add);
      foot.appendChild(swap);
    } else {
      note.textContent = "Or drag it onto the page.";
      var swapTo = it.kind === "basic" ? null : swapTarget(it);
      if (swapTo) {
        var whose = layerName(swapTo.el);
        var trade = el("button", "ed-as-do", swapTo.how === "style" ? "Swap style" : "Replace " + whose);
        trade.type = "button";
        trade.setAttribute("data-swap", swapTo.how);
        trade.title = swapTo.how === "style"
          ? "Give the selected " + whose + " this look. Its contents stay as they are."
          : "Put this in place of the selected " + whose + ". What it holds goes with it; Undo brings it back.";
        trade.addEventListener("click", function (event) {
          event.stopPropagation();
          swapAsset(it, swapTo);
        });
        // The one it would change, outlined on the page while pointed at.
        trade.addEventListener("pointerenter", function () {
          hovered = swapTo.el;
          refresh();
        });
        trade.addEventListener("pointerleave", function () {
          if (hovered === swapTo.el) hovered = null;
          refresh();
        });
        note.textContent = swapTo.how === "style" ? "Swap keeps its contents." : "Replace swaps it whole.";
        foot.appendChild(trade);
      }
      var where = it.kind === "basic" ? null : assetWhere(it);
      var go = el("button", "ed-as-do ed-as-primary", where ? "Add " + spotWords(where) : "Add by the selection");
      go.type = "button";
      go.addEventListener("click", function (event) {
        event.stopPropagation();
        useAsset(it, "add");
      });
      foot.appendChild(go);
    }
  }

  /* What the thing sits on in the page, so it shows on its own background. */
  /*
   * The stage's ground: what the thing sits on in the page, unless its
   * words would vanish on it. White words found on a white ground (their
   * dark ground is a gradient, an image, or somewhere the walk up cannot
   * see, as on a hidden shelf) get a dark stage, and dark words on a dark
   * one a light stage. The stage's Light and Dark override it.
   */
  var assetTone = "auto";
  var STAGE_DARK = "#1c1d21";
  var STAGE_LIGHT = "#ffffff";

  function stageBackground(it) {
    if (assetTone === "light") return STAGE_LIGHT;
    if (assetTone === "dark") return STAGE_DARK;
    if (it.kind === "slide" || it.kind === "basic") return "";
    var ground = pageGround(it.el);
    var own = rgbOf(window.getComputedStyle(it.el).backgroundColor);
    // Its own fill is what its words are on: the ground is only around it.
    if (own && own.a > 0.6) return ground;
    var ink = rgbOf(inkOf(it));
    var under = rgbOf(ground);
    if (ink && under && contrastOf(ink, under) < 2) return luminanceOf(ink) > 0.4 ? STAGE_DARK : STAGE_LIGHT;
    return ground;
  }

  /* The first opaque background behind an element, or white. */
  function pageGround(n) {
    for (var a = n.parentElement; a; a = a.parentElement) {
      var bg = window.getComputedStyle(a).backgroundColor;
      var c = rgbOf(bg);
      if (c && c.a > 0) return bg;
    }
    return "rgb(255, 255, 255)";
  }

  /* The colour of its words: its own, or its first run of text's. */
  function inkOf(it) {
    var words = it.kind === "style" ? it.el : Array.prototype.filter.call(it.el.querySelectorAll("*"), textLayer)[0] || it.el;
    return window.getComputedStyle(words).color;
  }

  function rgbOf(value) {
    var m = /rgba?\(([^)]*)\)/.exec(String(value || ""));
    if (!m) return null;
    var p = m[1].split(/[\s,\/]+/).filter(Boolean).map(parseFloat);
    if (p.length < 3 || p.some(isNaN)) return null;
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  }

  function luminanceOf(c) {
    var ch = [c.r, c.g, c.b].map(function (v) {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }

  function contrastOf(a, b) {
    var x = luminanceOf(a);
    var y = luminanceOf(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }

  /* --- what the stage says about it ------------------------------------- */

  /*
   * A line of facts under the stage: where it comes from, the slides it is
   * on (a click turns the deck to one), its size on the page, its other
   * looks (a click shows one), and the words it holds, which are what
   * gets retyped once it is in. Read from the page, so it says only what
   * the page shows.
   */
  var usedOnCache = null;
  var usedOnAt = -1;

  /* The deck's slides it is on, in order, as elements. */
  function usedOn(it) {
    var deck = typeof currentDeck === "function" ? currentDeck(false) : null;
    if (!deck || it.kind === "basic" || it.blank) return null;
    if (usedOnAt !== log.length || !usedOnCache) {
      usedOnCache = {};
      usedOnAt = log.length;
    }
    var key = it.kind + ":" + it.key;
    if (usedOnCache[key]) return usedOnCache[key];
    var out = deck.members.filter(function (m) {
      if (it.kind === "slide") {
        var tag = slideLabel(m);
        return (tag ? "layout:" + tag.toLowerCase() : slideParts(m).join(" + ") || "Empty") === it.sig;
      }
      var same = m.getElementsByTagName(it.tag);
      for (var i = 0; i < same.length; i++) if (assetKeyOf(same[i]) === it.key) return true;
      return false;
    });
    usedOnCache[key] = out;
    return out;
  }

  /* Where the one shown is from, in a word or three; "" for the page itself. */
  function originOf(it) {
    if (it.kind === "slide") {
      if (!it.library) return "";
      return ["Slide library", it.group, it.density].filter(Boolean).join(" · ");
    }
    if (it.el.closest(SHELF_SELECTOR)) return "Component shelf";
    if (it.el.closest("[data-slide-library]")) return "Slide library";
    if (!it.el.getClientRects().length) return "Hidden on the page";
    return "";
  }

  /* Its other looks: the same tag and first class, other classes. */
  function looksOf(it) {
    if (it.kind !== "comp" && it.kind !== "style") return [];
    var fam = assetFamily(it.el);
    return assetList.filter(function (o) {
      return o !== it && o.el && (o.kind === "comp" || o.kind === "style") && assetFamily(o.el) === fam;
    });
  }

  /* The words it holds, run by run. */
  function wordsOf(it) {
    if (it.kind !== "comp") return [];
    return Array.prototype.filter.call(it.el.querySelectorAll("*"), textLayer)
      .map(function (n) { return clip(n.textContent, 18); })
      .filter(Boolean);
  }

  function fact(name, value) {
    var f = el("span", "ed-as-fact");
    f.appendChild(el("small", null, name));
    if (typeof value === "string") f.appendChild(el("span", null, value));
    else f.appendChild(value);
    return f;
  }

  function chip(text, title, run, on) {
    var b = el("button", "ed-as-chip", text);
    b.type = "button";
    b.title = title;
    if (on) b.setAttribute("data-on", "");
    b.addEventListener("click", function (event) {
      event.stopPropagation();
      run();
    });
    return b;
  }

  /* Turns the deck to one of its slides, the way Add slide does: by its own state. */
  function turnTo(m) {
    var deck = typeof currentDeck === "function" ? currentDeck(true) : null;
    if (!deck || deck.shown === m || deck.members.indexOf(m) < 0) return;
    quiet(function () {
      swapDeckState(deck.shown, m);
    });
    deckSeenAt = 0;
    if (m.scrollIntoView) m.scrollIntoView({ block: "nearest" });
    refresh();
  }

  function stageFacts(it, size) {
    var info = el("div", "ed-as-info");
    var from = originOf(it);
    if (from) info.appendChild(fact("From", from));
    var on = usedOn(it);
    if (on) {
      var deck = currentDeck(false);
      if (!on.length) info.appendChild(fact("Used on", "no slide yet"));
      else {
        var chips = el("span", "ed-as-chips");
        on.slice(0, 8).forEach(function (m) {
          var n = deck.members.indexOf(m) + 1;
          chips.appendChild(chip(String(n), "Turn the deck to slide " + n, function () { turnTo(m); }, m === deck.shown));
        });
        if (on.length > 8) chips.appendChild(el("span", "ed-as-more", "+" + (on.length - 8)));
        info.appendChild(fact(on.length === 1 ? "On slide" : "On " + on.length + " slides", chips));
      }
    }
    if (size && it.kind !== "slide") info.appendChild(fact("Size", Math.round(size[0]) + " × " + Math.round(size[1])));
    var looks = looksOf(it);
    if (looks.length) {
      var lk = el("span", "ed-as-chips");
      looks.slice(0, 4).forEach(function (o) {
        var extra = o.cls.split(" ").slice(1).join(" ").replace(/[-_]+/g, " ") || "plain";
        lk.appendChild(chip(extra, "Show " + (o.name || o.key), function () {
          focusAsset(o);
          var row = ui.assetList && ui.assetList.querySelector('[data-key="' + cssEscape(o.key) + '"]');
          if (row && row.scrollIntoView) row.scrollIntoView({ block: "nearest" });
        }));
      });
      info.appendChild(fact(looks.length === 1 ? "Other look" : "Other looks", lk));
    }
    var words = wordsOf(it);
    if (words.length) info.appendChild(fact("Text", words.slice(0, 4).map(function (w) { return "“" + w + "”"; }).join(" ")));
    return info.childNodes.length ? info : null;
  }

  function useAsset(it, how) {
    if (it.kind === "slide") return how === "replace" ? replaceSlide(it.el) : addSlide(it.el);
    addAsset(it, null);
  }

  /* Above the bar, like Describe's stack; below it when the bar is at the top. */
  function placeAssets(left, width) {
    var box = ui.assets;
    if (!box) return;
    if (ui.bar.hidden || !assetsOpen) {
      box.hidden = true;
      return;
    }
    var r = ui.bar.getBoundingClientRect();
    var w = Math.min(Math.max(width, 640), hostWin.innerWidth - 16);
    box.style.width = w + "px";
    box.style.left = Math.max(8, Math.min(hostWin.innerWidth - w - 8, left + width / 2 - w / 2)) + "px";
    if (ui.bar.style.top) {
      box.style.top = r.bottom + 8 + "px";
      box.style.bottom = "";
    } else {
      box.style.top = "";
      box.style.bottom = hostWin.innerHeight - r.top + 8 + "px";
    }
  }

  /* --- adding one ------------------------------------------------------ */

  /* Inside a component's kind, beside the nearest one: a card goes by cards. */
  function besideKind(from, key) {
    for (var a = from; a && !isRoot(a); a = a.parentElement) {
      var parent = a.parentElement;
      if (!parent || stampOf(a) === null || whyNot(a)) continue;
      for (var i = 0; i < parent.children.length; i++) {
        if (assetKeyOf(parent.children[i]) === key) return a;
      }
    }
    return null;
  }

  /* Where a click adds it: beside its own kind when the selection is in one, else by the selection. */
  function assetWhere(it) {
    var by = it.kind === "comp" && selected ? besideKind(selected, it.key) : null;
    var where = by ? { target: by, place: "after", parent: elementOf(by.parentElement) } : selectionSpot();
    if (!where || !where.target) where = { target: it.el, place: "after", parent: elementOf(it.el.parentElement) };
    return where;
  }

  /*
   * A free drop from Insert (Cmd held): into the container under the
   * pointer, placed where the copy's top-left corner is, as a moved layer
   * is with Cmd.
   */
  function freeSpot(it, x, y) {
    var r = it.el.getBoundingClientRect();
    var host = hostUnder(x, y, Math.min(r.width, 40), Math.min(r.height, 40), null);
    if (!host) return null;
    return {
      target: host, place: "inside", parent: host, box: host.getBoundingClientRect(),
      free: { x: x - r.width / 2, y: y - r.height / 2, width: cssLength(it.el, "width", r.width) },
    };
  }

  function addAsset(it, at) {
    if (busy || unavailable || stale) return;
    if (editing) commitText();
    if (it.kind === "basic") {
      closeAssets();
      return insert(it.insert, null, at || null);
    }
    if (it.kind === "slide") return addSlide(it.blank ? null : it.el);
    if (!it.el.isConnected) {
      message = "That one is no longer on the page.";
      assetSig = "";
      refresh();
      return;
    }
    var where = at || assetWhere(it);
    var said = where.free ? "freely in " + label(where.target) : spotWords(where);
    // Its look where it is now, to offer back if its new place changes it.
    var look = lookOf(it.el);
    var from = it.el.parentElement;
    var made = null;
    var failed = false;
    var steps = [];
    if (where.free) steps.push(holderStep(where.target));
    steps.push(function (next, stop) {
      copyTo(it.el, where.target, where.place, function (copy) {
        made = copy;
        next();
      }, function () {
        failed = true;
        stop();
        // A group stopped short does not reach its end below: said here.
        message = "Couldn't add " + assetWhat(it) + " there.";
        refresh();
      }, "insert of " + label(it.el));
    });
    if (where.free) {
      steps.push(inlineStep(function () {
        return made;
      }, function () {
        return made ? freeProps(made, where.free.x, where.free.y, where.free.width) : null;
      }, "position"));
    }
    runGroup(steps, "insert of " + label(it.el), function () {
      if (failed || !made) {
        message = "Couldn't add " + assetWhat(it) + " there.";
        refresh();
        return;
      }
      var copy = made;
      // Out of the way, so what was added can be seen; Insert brings it back.
      closeAssets();
      selectMany([copy]);
      if (copy.scrollIntoView) copy.scrollIntoView({ block: "nearest", inline: "nearest" });
      message = "Added " + assetWhat(it) + " " + said + "." + (it.kind === "style" ? " Type to replace its words." : " Undo with " + UNDO_KEY + ".");
      if (copy.parentElement !== from) offerLook(copy, look);
      if (it.kind === "style" && retypable(copy)) startText();
      refresh();
    });
  }

  /* --- swapping one for another ------------------------------------------ */

  /*
   * What a component or text style from Insert would swap with: the
   * nearest layer at or around the selection of its own tag, which keeps
   * its contents and takes the look ("style"); failing that, for a
   * component, the nearest of the same category, which it replaces whole
   * ("replace"). Never itself, nothing it is inside or holds, and nothing
   * that already looks like it.
   */
  function swapTarget(it) {
    if (!selected || !selected.isConnected || (it.kind !== "comp" && it.kind !== "style")) return null;
    var cats = {};
    assetList.forEach(function (a) {
      cats[a.key] = a.cat;
    });
    function fits(a) {
      return a !== it.el && !a.contains(it.el) && !it.el.contains(a) && stampOf(a) !== null && !whyNot(a);
    }
    for (var a = selected; a && !isRoot(a); a = a.parentElement) {
      if (a.tagName !== it.el.tagName || !fits(a)) continue;
      if (assetKeyOf(a) === it.key && (a.getAttribute("style") || "") === (it.el.getAttribute("style") || "")) return null;
      return { el: a, how: "style" };
    }
    if (it.kind !== "comp") return null;
    for (var b = selected; b && !isRoot(b); b = b.parentElement) {
      if (cats[assetKeyOf(b)] === it.cat && fits(b)) return { el: b, how: "replace" };
    }
    return null;
  }

  /*
   * The swap itself, one edit to undo. A restyle changes classes one by
   * one on the page as the file does, so classes the page's script has
   * toggled since are kept; a replace puts a copy of the other component
   * in place of this one, stamped where the file now has it.
   */
  function swapAsset(it, swap) {
    if (busy || unavailable || stale) return;
    if (editing) commitText();
    var target = swap.el;
    if (!target.isConnected || !it.el.isConnected) {
      message = "That one is no longer on the page.";
      assetSig = "";
      return refresh();
    }
    var name = layerName(target);
    var plan = null;
    var parts = null;
    var copy = null;
    var parent = null;
    var next = null;
    act(
      { op: "swap", at: stampOf(target), like: stampOf(it.el) },
      "swap of " + name,
      function (data) {
        if (!plan) plan = data.swapped;
        if (plan.how === "style") {
          if (!parts) {
            parts = [];
            plan.parts.forEach(function (p) {
              var n = p.at === stampOf(target) ? target : target.querySelector("[" + ATTR + '="' + p.at + '"]');
              if (!n) return;
              parts.push({
                el: n,
                add: p.add.filter(function (c) { return !n.classList.contains(c); }),
                remove: p.remove.filter(function (c) { return n.classList.contains(c); }),
                restyle: p.style !== undefined,
                style: p.style,
                was: n.getAttribute("style"),
              });
            });
          }
          quiet(function () {
            parts.forEach(function (p) {
              p.remove.forEach(function (c) { p.el.classList.remove(c); });
              p.add.forEach(function (c) { p.el.classList.add(c); });
              if (p.restyle) {
                if (p.style === null) p.el.removeAttribute("style");
                else p.el.setAttribute("style", p.style);
              }
              if (p.el.getAttribute("class") === "") p.el.removeAttribute("class");
            });
          });
          remap(data.edits);
          return;
        }
        if (!copy) {
          copy = it.el.cloneNode(true);
          restamp(copy, data.relocated || [], false);
        }
        parent = target.parentNode;
        next = target.nextSibling;
        // Out before the stamps move, as a delete is: the old one keeps its
        // offsets, which are right again once the swap is undone.
        target.remove();
        remap(data.edits);
        parent.insertBefore(copy, next && next.parentNode === parent ? next : null);
        if (selected === target) selected = null;
      },
      function (back) {
        if (plan.how === "style") {
          remap(back.edits);
          quiet(function () {
            parts.forEach(function (p) {
              p.add.forEach(function (c) { p.el.classList.remove(c); });
              p.remove.forEach(function (c) { p.el.classList.add(c); });
              if (p.restyle) {
                if (p.was === null) p.el.removeAttribute("style");
                else p.el.setAttribute("style", p.was);
              }
              if (p.el.getAttribute("class") === "") p.el.removeAttribute("class");
            });
          });
          return;
        }
        copy.remove();
        remap(back.edits);
        parent.insertBefore(target, next && next.parentNode === parent ? next : null);
        if (selected === copy) selected = null;
      },
      function () {
        closeAssets();
        var now = plan.how === "style" ? target : copy;
        selectMany([now]);
        if (now.scrollIntoView) now.scrollIntoView({ block: "nearest", inline: "nearest" });
        message = (plan.how === "style"
          ? "Gave " + name + " the look of " + assetWhat(it) + "; its contents are as they were."
          : "Replaced " + name + " with " + assetWhat(it) + ".") + " Undo with " + UNDO_KEY + ".";
        refresh();
      },
      function () {
        message = "Couldn't swap " + name + " for " + assetWhat(it) + ".";
        refresh();
      },
    );
  }

  /* --- dragging one onto the page ---------------------------------------- */

  /* A point in the overlay's window, in the page's. */
  function fromHost(x, y) {
    if (!child) return { x: x, y: y };
    var f = frameEl.getBoundingClientRect();
    var scale = frameEl.offsetWidth ? f.width / frameEl.offsetWidth : 1;
    return { x: (x - f.left) / scale - frameEl.clientLeft, y: (y - f.top) / scale - frameEl.clientTop };
  }

  /* Over the bar, the panel or the palette: nowhere to drop. */
  function overOverlay(x, y) {
    var d = hostWin.document;
    if (!d.elementFromPoint) return false;
    var hit = d.elementFromPoint(x, y);
    return !!(hit && hit.closest && hit.closest("#osp-overlay-host"));
  }

  function assetSpot(it, x, y) {
    if (it.kind === "comp") {
      var by = besideKind(elementOf(elementAtPoint(x, y)), it.key);
      if (by) return besideSpot(by, x, y);
    }
    return spotAt(x, y);
  }

  /*
   * A press on a card: past a few pixels it is a drag. The pointer is held
   * by the card, so the moves arrive here wherever it goes, the page's
   * frame included; the palette fades and lets the page show through.
   */
  function startAssetDrag(event, it, tile) {
    if (event.button !== 0 || busy || unavailable || stale) return;
    var sx = event.clientX;
    var sy = event.clientY;
    var mine = null;
    try {
      tile.setPointerCapture(event.pointerId);
    } catch (e) {}
    function move(m) {
      if (!mine) {
        if (Math.abs(m.clientX - sx) + Math.abs(m.clientY - sy) <= DRAG_START) return;
        if (editing) commitText();
        closeMenus();
        mine = { kind: it.kind === "basic" ? it.insert : "asset", asset: it, drag: true, like: null };
        placing = mine;
        ui.assets.setAttribute("data-dragging", "");
      }
      if (placing !== mine) return;
      var p = fromHost(m.clientX, m.clientY);
      // A copy of what is being added follows the pointer, as a moved layer does.
      if (it.el && it.el.isConnected) {
        startLift(it.el, true);
        liftAt(m.clientX, m.clientY);
      }
      var over = overOverlay(m.clientX, m.clientY);
      spot = over ? null : freeKey(m) && it.el ? freeSpot(it, p.x, p.y) : assetSpot(it, p.x, p.y);
      refresh();
    }
    function up() {
      stop();
      endLift();
      if (!mine) return;
      // The click the release makes ends the drag; it selects nothing.
      dragged = true;
      tile.setAttribute("data-dragged", "");
      setTimeout(function () {
        tile.removeAttribute("data-dragged");
      }, 0);
      if (ui.assets) ui.assets.removeAttribute("data-dragging");
      if (placing !== mine) return;
      var at = spot;
      placing = null;
      spot = null;
      if (at && at.target) addAsset(it, at);
      else {
        message = "";
        refresh();
      }
    }
    function cancel() {
      stop();
      endLift();
      if (ui.assets) ui.assets.removeAttribute("data-dragging");
      if (mine && placing === mine) stopPlacing();
    }
    function stop() {
      assetDrop = null;
      hostWin.removeEventListener("pointermove", move, true);
      hostWin.removeEventListener("pointerup", up, true);
      hostWin.removeEventListener("pointercancel", cancel, true);
    }
    assetDrop = up;
    hostWin.addEventListener("pointermove", move, true);
    hostWin.addEventListener("pointerup", up, true);
    hostWin.addEventListener("pointercancel", cancel, true);
  }

  /* What the bar says while one is being dragged. */
  function assetHint() {
    var it = placing.asset;
    var key = MAC ? "\u2318" : "Ctrl";
    if (spot && spot.free) return "Release to place " + assetWhat(it) + " freely in " + label(spot.target) + ". Let go of " + key + " to put it in the layout.";
    if (spot && spot.target) return "Release to add " + assetWhat(it) + " " + spotWords(spot) + "." + (it.el ? " Hold " + key + " to place it freely." : "");
    return "Drag onto the page to add " + assetWhat(it) + ". Esc to stop.";
  }
`;
