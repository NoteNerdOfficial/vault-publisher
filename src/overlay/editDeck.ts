/**
 * Edit mode's slide decks, as they run in the browser: spliced into
 * `EDIT_SCRIPT`'s closure after the tools.
 *
 * Kept as a raw string like the other parts. Nothing here may contain a
 * backtick or a dollar sign followed by a brace.
 *
 * **What a deck is** is the review overlay's rule, read the same way (see
 * the view section of `overlayScript.ts`): a run of same-tag siblings of
 * which exactly one is shown and at least one is hidden. That is a
 * structural signature, not a naming convention, so it finds a deck built
 * by hand, by a generator or by a framework without knowing which, and an
 * ordinary page, where nothing behaves that way, never gets the button.
 * The two scripts are separate closures, so the walk is repeated here
 * rather than shared, and it has to stay the same rule: a page Edit mode
 * calls a deck is a page whose comments the overlay keeps per slide.
 *
 * **Add slide** writes an empty slide after the one on screen (see
 * `newSlide` in `edit.ts` for what goes in the file), builds the same
 * element on the page, and turns the deck to it the way the overlay turns
 * to a comment's slide: by swapping the attributes that carry which page is
 * up. The deck's own script is not asked, because there is no way to ask
 * it; its counter is out of step until the next Prev or Next, and a deck
 * that lists its slides once at load only counts the new one after Reload.
 * The page is not reloaded for it, so the edit stays on the undo stack and
 * the deck stays where the user was.
 *
 * A page's **slide library** (a hidden element marked `data-slide-library`,
 * holding one example of each layout) is skipped by the walk, wherever it
 * sits: hidden among the slides it would otherwise read as one more page.
 * Insert offers its layouts, and Add slide copies one like any slide.
 *
 * **Replace** (from Insert) gives the slide on screen another layout and
 * keeps every word on it; see `replaceSlide` below.
 *
 * **Delete slide** is the server's ordinary delete of the slide on screen,
 * with the deck turned to its neighbour first, so the page is never left
 * with every slide hidden.
 */
export const EDIT_DECK = String.raw`
  /* --- slide decks ----------------------------------------------------- */

  var DECK_SCAN_LIMIT = 600;
  var DECK_STATE_ATTRS = [
    "class", "style", "hidden", "open", "aria-hidden", "aria-selected", "aria-current",
    "aria-expanded", "data-active", "data-state", "data-current", "data-visible",
  ];

  /* Whether this element itself is shown, saying nothing about its parents. */
  function deckShown(node) {
    if (node.hasAttribute("hidden")) return false;
    if (node.getAttribute("aria-hidden") === "true") return false;
    var style = window.getComputedStyle(node);
    if (style.display === "none") return false;
    if (style.visibility === "hidden" || style.visibility === "collapse") return false;
    if (style.opacity === "0") return false;
    var body = document.body;
    var laidOut = body && (body.offsetWidth || body.offsetHeight);
    if (laidOut && !(node.offsetWidth || node.offsetHeight || node.getClientRects().length)) return false;
    return true;
  }

  /*
   * Every run of same-tag siblings with one page up and the rest hidden, as
   * { members, shown }, outermost first.
   */
  function deckGroupsHere() {
    if (!document.body) return [];
    var found = [];
    var queue = [document.body];
    var seen = 0;
    while (queue.length && seen < DECK_SCAN_LIMIT) {
      var parent = queue.shift();
      var groups = Object.create(null);
      var order = [];
      var shown = [];
      for (var i = 0; i < parent.children.length; i++) {
        var kid = parent.children[i];
        // A slide library is the page's stock of layouts, never one of its pages.
        if (ours(kid) || kid.hasAttribute("data-slide-library")) continue;
        seen++;
        var up = deckShown(kid);
        if (up) shown.push(kid);
        var tag = "t" + kid.tagName.toLowerCase();
        if (!groups[tag]) {
          groups[tag] = { members: [], shown: [] };
          order.push(tag);
        }
        groups[tag].members.push(kid);
        if (up) groups[tag].shown.push(kid);
      }
      for (var g = 0; g < order.length; g++) {
        var group = groups[order[g]];
        if (group.shown.length === 1 && group.members.length > 1) {
          found.push({ members: group.members, shown: group.shown[0] });
        }
      }
      for (var j = 0; j < shown.length; j++) queue.push(shown[j]);
    }
    return found;
  }

  /*
   * The deck a new slide goes into: the innermost one whose page on screen
   * holds the selection, or else the outermost on the page. Null on a page
   * that is not a deck.
   *
   * The walk reads computed styles, and the bar is refreshed on every
   * pointer move, so the answer is kept for a moment rather than asked for
   * each time; a page turn is seen within that moment.
   */
  var deckSeen = null;
  var deckSeenAt = 0;
  function currentDeck(fresh) {
    var now = Date.now();
    if (!fresh && now - deckSeenAt < 400) return deckSeen;
    deckSeenAt = now;
    var groups = deckGroupsHere();
    var pick = null;
    for (var i = 0; i < groups.length; i++) {
      if (selected && groups[i].shown.contains(selected)) pick = groups[i];
    }
    deckSeen = pick || groups[0] || null;
    return deckSeen;
  }

  /* A layout in the page's slide library: a child of the element marked so. */
  function inSlideLibrary(n) {
    var p = n && n.parentElement;
    return !!(p && p.hasAttribute("data-slide-library"));
  }

  /* Takes another page's attribute as this one's, or drops it. */
  function copyAttr(to, from, name) {
    var value = from.getAttribute(name);
    if (value === null) to.removeAttribute(name);
    else to.setAttribute(name, value);
  }

  /*
   * Classes that say a page is up or not, as opposed to what it is. Only
   * these change hands in a swap: a slide's own classes (a layout's
   * two-col, a title slide's title) stay on the slide, where swapping the
   * whole attribute would hand them to its neighbour.
   */
  var DECK_STATE_CLASS = /(^|[-_])(active|current|present|past|future|visible|hidden|show|shown|selected|on|off|open)$/i;

  function stateClasses(n) {
    return String(n.getAttribute("class") || "").split(/\s+/).filter(function (c) {
      return c && DECK_STATE_CLASS.test(c);
    });
  }

  /*
   * Gives each page the other's state classes, keeping its own. A deck whose
   * state classes are none of the known words gets the whole attribute
   * swapped, as before.
   */
  function swapStateClasses(a, b) {
    var fromA = stateClasses(a);
    var fromB = stateClasses(b);
    if (!fromA.length && !fromB.length) {
      var cls = a.getAttribute("class");
      copyAttr(a, b, "class");
      if (cls === null) b.removeAttribute("class");
      else b.setAttribute("class", cls);
      return;
    }
    fromA.forEach(function (c) { a.classList.remove(c); });
    fromB.forEach(function (c) { b.classList.remove(c); });
    fromB.forEach(function (c) { a.classList.add(c); });
    fromA.forEach(function (c) { b.classList.add(c); });
  }

  /* Swaps which of two pages is up, in the deck's own vocabulary. */
  function swapDeckState(a, b) {
    swapStateClasses(a, b);
    for (var i = 0; i < DECK_STATE_ATTRS.length; i++) {
      var name = DECK_STATE_ATTRS[i];
      if (name === "class") continue;
      var fromA = a.getAttribute(name);
      copyAttr(a, b, name);
      if (fromA === null) b.removeAttribute(name);
      else b.setAttribute(name, fromA);
    }
  }

  /*
   * Adds a slide after the one on screen: an empty one with a heading, or,
   * given another slide of the deck, one laid out like it, words and all.
   * The second is what Insert's Slides offers.
   */
  function addSlide(like) {
    if (busy || editing || unavailable || stale) return;
    var deck = currentDeck(true);
    if (!deck) {
      message = "This page isn't a slide deck: no run of pages with one shown at a time.";
      return refresh();
    }
    var from = deck.shown;
    var why = whyNot(from) || (like ? whyNot(like) : "");
    if (why) {
      message = why;
      return refresh();
    }
    if (like && deck.members.indexOf(like) === -1 && !inSlideLibrary(like)) {
      message = "That slide isn't in this deck or its library any more.";
      return refresh();
    }
    // The layout as it is now: what the file holds, before the copy is made.
    var kids = like
      ? Array.prototype.map.call(like.childNodes, function (k) {
          return k.cloneNode(true);
        })
      : null;
    // A page of the deck that is hidden, for how this deck hides one.
    var asHidden = null;
    for (var m = 0; m < deck.members.length && !asHidden; m++) {
      if (deck.members[m] !== from) asHidden = deck.members[m];
    }
    var name = label(from);
    var made = null;
    var heading = null;
    var body = { op: "slide", at: stampOf(from) };
    if (like) body.like = stampOf(like);
    act(
      body,
      (like ? "new slide like " + label(like) : "new slide") + " after " + name,
      function (data) {
        remap(data.edits);
        if (!made) {
          var info = data.slide;
          made = document.createElement(from.tagName.toLowerCase());
          if (info.cls) made.className = info.cls;
          if (info.layout) made.setAttribute(info.layout[0], info.layout[1]);
          if (kids) {
            kids.forEach(function (k) {
              made.appendChild(k);
            });
            // The copies carry the template's stamps; each moves to where
            // the server says its element now starts in the file.
            restamp(made, data.relocated || [], false);
            heading = made.querySelector("h1, h2, h3, h4, h5, h6");
          } else {
            heading = document.createElement(info.heading);
            if (info.headingCls) heading.className = info.headingCls;
            heading.textContent = "New slide";
            heading.setAttribute(ATTR, String(info.headingAt));
            made.appendChild(heading);
          }
          made.setAttribute(ATTR, String(data.created));
        }
        quiet(function () {
          from.parentNode.insertBefore(made, from.nextSibling);
          // Hidden the way this deck hides a page, then turned to.
          if (asHidden) {
            for (var i = 0; i < DECK_STATE_ATTRS.length; i++) {
              if (DECK_STATE_ATTRS[i] !== "class") copyAttr(made, asHidden, DECK_STATE_ATTRS[i]);
            }
          }
          swapDeckState(from, made);
        });
        deckSeenAt = 0;
      },
      function (back) {
        quiet(function () {
          swapDeckState(made, from);
          made.remove();
        });
        remap(back.edits);
        if (selected && made.contains(selected)) selected = null;
        deckSeenAt = 0;
      },
      function () {
        if (typeof closeAssets === "function") closeAssets();
        select(heading || made);
        message = "Added a slide after " + name + ". Undo with " + UNDO_KEY +
          ". If the deck's own arrows skip it, Reload.";
        if (heading && retypable(heading)) startText();
        else refresh();
      },
    );
  }

  /*
   * Gives the slide on screen another layout, keeping every word on it.
   *
   * The server decides where each word goes (see replaceSlide in edit.ts)
   * and sends back the slide's new contents with a stamp for each element;
   * the page swaps the slide's children for those and adds and takes away
   * the layout's classes one by one, so the classes a deck's script toggles
   * stay. The slide itself, its place and its stamp are unchanged, so the
   * deck stays on it. The old children are kept whole for Undo, taken out
   * of the page before the stamps move so theirs are right again then.
   */
  function replaceSlide(like) {
    if (busy || editing || unavailable || stale) return;
    var deck = currentDeck(true);
    if (!deck) {
      message = "This page isn't a slide deck: no run of pages with one shown at a time.";
      return refresh();
    }
    var cur = deck.shown;
    var why = whyNot(cur) || whyNot(like);
    if (why) {
      message = why;
      return refresh();
    }
    if (like === cur) {
      message = "That's the layout of the slide on screen already.";
      return refresh();
    }
    var name = "slide " + (deck.members.indexOf(cur) + 1);
    var info = null;
    var oldKids = null;
    var newKids = null;
    var oldClass = null;
    var oldLayout = null;
    act(
      { op: "replace-slide", at: stampOf(cur), like: stampOf(like) },
      "layout of " + name,
      function (data) {
        if (!info) info = data.replaced;
        oldKids = Array.prototype.slice.call(cur.childNodes);
        oldClass = cur.getAttribute("class");
        if (info.layout) oldLayout = cur.getAttribute(info.layout[0]);
        quiet(function () {
          oldKids.forEach(function (k) {
            cur.removeChild(k);
          });
        });
        remap(data.edits);
        if (!newKids) {
          var box = document.createElement(cur.tagName.toLowerCase());
          box.innerHTML = info.inner;
          var made = box.querySelectorAll("*");
          // The browser reads the markup into the same elements the server
          // did; if it somehow didn't, no stamp at all beats a wrong one.
          var trusted = made.length === info.stamps.length;
          for (var i = 0; i < made.length; i++) {
            if (trusted) made[i].setAttribute(ATTR, String(info.stamps[i]));
          }
          newKids = Array.prototype.slice.call(box.childNodes);
        }
        quiet(function () {
          newKids.forEach(function (k) {
            cur.appendChild(k);
          });
          info.removeClasses.forEach(function (c) {
            cur.classList.remove(c);
          });
          info.addClasses.forEach(function (c) {
            cur.classList.add(c);
          });
          if (info.layout) {
            if (info.layout[1] === null) cur.removeAttribute(info.layout[0]);
            else cur.setAttribute(info.layout[0], info.layout[1]);
          }
        });
        if (selected && !selected.isConnected) selected = null;
        deckSeenAt = 0;
      },
      function (back) {
        quiet(function () {
          newKids.forEach(function (k) {
            if (k.parentNode) k.parentNode.removeChild(k);
          });
        });
        remap(back.edits);
        quiet(function () {
          oldKids.forEach(function (k) {
            cur.appendChild(k);
          });
          if (oldClass === null) cur.removeAttribute("class");
          else cur.setAttribute("class", oldClass);
          if (info.layout) {
            if (oldLayout === null) cur.removeAttribute(info.layout[0]);
            else cur.setAttribute(info.layout[0], oldLayout);
          }
        });
        if (selected && !selected.isConnected) selected = null;
        deckSeenAt = 0;
      },
      function () {
        if (typeof closeAssets === "function") closeAssets();
        select(cur);
        message = "Gave " + name + " the " + (layoutLabelOf(like) || "chosen") + " layout" +
          (info.added
            ? ". " + info.added + (info.added === 1 ? " part" : " parts") + " with no place in it " +
              (info.added === 1 ? "is" : "are") + " at the end of the slide"
            : ", with every word in a place of its own") +
          ". Undo with " + UNDO_KEY + ".";
        refresh();
      },
    );
  }

  /* The deck's own name for a layout, as Insert shows it, or "". */
  function layoutLabelOf(n) {
    var attrs = ["data-layout", "data-template", "data-slide-layout"];
    for (var i = 0; i < attrs.length; i++) {
      var v = String(n.getAttribute(attrs[i]) || "").trim();
      if (v) return v.replace(/[-_]+/g, " ");
    }
    return "";
  }

  /*
   * Deletes the slide on screen and turns the deck to the one after it, or
   * the one before when it was the last.
   *
   * The turn is made before the slide goes, by the same swap Add slide uses:
   * the neighbour takes the attributes that made this slide the one up, and
   * this slide takes the neighbour's hidden ones, which is the state it has
   * to be in when Undo puts it back behind the neighbour. Undo swaps them
   * again, so the deck lands where it was. A deck is never left with no
   * slide: the last one stays.
   */
  function deleteSlide() {
    if (busy || editing || unavailable || stale) return;
    var deck = currentDeck(true);
    if (!deck) {
      message = "This page isn't a slide deck: no run of pages with one shown at a time.";
      return refresh();
    }
    var from = deck.shown;
    if (deck.members.length < 2) {
      message = "That's the deck's only slide, so it stays.";
      return refresh();
    }
    var why = whyNot(from);
    if (why) {
      message = why;
      return refresh();
    }
    var at = deck.members.indexOf(from);
    var to = deck.members[at + 1] || deck.members[at - 1];
    var name = label(from);
    var parent = null;
    var next = null;
    act(
      { op: "delete", at: stampOf(from) },
      "delete of slide " + name,
      function (data) {
        parent = from.parentNode;
        next = from.nextSibling;
        quiet(function () {
          swapDeckState(from, to);
          // Out of the page before the stamps move, as Delete does: the
          // removed slide keeps the offsets it had, right again on Undo.
          from.remove();
        });
        remap(data.edits);
        if (selected && (selected === from || from.contains(selected))) {
          selected = null;
          selection = [];
        }
        deckSeenAt = 0;
      },
      function (back) {
        remap(back.edits);
        quiet(function () {
          parent.insertBefore(from, next && next.parentNode === parent ? next : null);
          swapDeckState(to, from);
        });
        deckSeenAt = 0;
      },
      function () {
        message = "Deleted slide " + name + ". Undo with " + UNDO_KEY + ".";
        refresh();
      },
    );
  }
`;
