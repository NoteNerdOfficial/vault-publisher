/**
 * Components and their instances, as Figma has them, as they run in the
 * browser: spliced into `EDIT_SCRIPT`'s closure after the move chunk.
 *
 * **In the file.** A main component is a layer with `data-component="Card"`;
 * an instance is one with `data-instance-of="Card"`. Nothing else is kept
 * anywhere: the link is read back from the page every time, so a file rewritten
 * outside the editor keeps its components as long as it keeps the attributes.
 *
 * **Making instances.** Duplicate, paste, Alt-drag and Insert of a main or an
 * instance make an instance; a main inside what is copied becomes an
 * instance in the copy, so there is only ever one main per name. A new
 * instance takes its source's look, overrides included, written down where
 * its new place would change it, so it looks the same in any screen. Moving
 * a main or an instance keeps its look the same way, without asking.
 *
 * **The linked look.** After any style edit, every main whose look changed
 * hands the change on to its instances, layer by layer (the layers paired by
 * their order inside the component). A property an instance's layer already
 * had different from the main is an override and is left alone; the rest
 * follow. The hand-on is part of the edit's step in the history, so one Undo
 * takes back both. Only a style edit does this: a move changes how a main
 * looks by changing where it is, which is not a change to the component.
 *
 * **The linked structure.** An edit that changes a main's layers or words
 * (adding, deleting, moving or retyping inside it) makes each instance again:
 * a fresh copy of the main goes in after it, each layer the main still has
 * is given back the instance's look, words and attributes (src, alt, href,
 * its own styles), a layer new to the main looks as it does in the main, and
 * the old instance goes. Layers are paired by being the same element in
 * the main before and after the edit. An instance whose layers no longer
 * match its main's is left alone, and the panel says why. All of it is part
 * of the edit's step in the history.
 *
 * Raw strings, like the other chunks: no backticks, and no dollar sign
 * followed by a brace.
 */
export const EDIT_COMPONENTS = String.raw`
  /* --- components: finding them ---------------------------------------- */

  var MAIN_ATTR = "data-component";
  var INST_ATTR = "data-instance-of";

  /* What an instance follows from its main: the look, and how it lays out its layers. */
  var LINKED = LOOK.concat([
    "flex-wrap", "grid-template-columns", "grid-template-rows", "text-decoration-line", "visibility",
    "overflow", "rotate", "scale", "filter", "backdrop-filter", "mix-blend-mode", "font-variant-caps",
  ]);

  /* Edits that change how something looks, and so may change a main. */
  var STYLE_OPS = { "inline-style": 1, "rule-style": 1, "add-rule": 1, fill: 1, stroke: 1, font: 1, "background-color": 1, hide: 1 };

  function isMain(n) {
    return !!(n && n.hasAttribute && n.hasAttribute(MAIN_ATTR));
  }

  function isInstance(n) {
    return !!(n && n.hasAttribute && n.hasAttribute(INST_ATTR));
  }

  /* The main or instance n is, or is inside: the component it belongs to. */
  function componentOf(n) {
    return n && n.closest ? n.closest("[" + MAIN_ATTR + "], [" + INST_ATTR + "]") : null;
  }

  function nameOf(root) {
    return isMain(root) ? root.getAttribute(MAIN_ATTR) : isInstance(root) ? root.getAttribute(INST_ATTR) : null;
  }

  function mains() {
    return Array.prototype.slice.call(document.querySelectorAll("[" + MAIN_ATTR + "]")).filter(function (n) {
      return !ours(n);
    });
  }

  function mainNamed(name) {
    var all = mains();
    for (var i = 0; i < all.length; i++) if (all[i].getAttribute(MAIN_ATTR) === name) return all[i];
    return null;
  }

  function instancesOf(name) {
    return Array.prototype.slice.call(document.querySelectorAll("[" + INST_ATTR + "]")).filter(function (n) {
      return n.getAttribute(INST_ATTR) === name && !ours(n);
    });
  }

  /* The kinds of its layers, in order: an instance pairs with its main only while these match. */
  function shapeOf(root) {
    return lookLayers(root).map(function (n) {
      return n.tagName;
    }).join(" ");
  }

  function linkedLook(root) {
    return lookLayers(root).map(function (n) {
      var cs = window.getComputedStyle(n);
      var o = {};
      LINKED.forEach(function (p) {
        o[p] = cs.getPropertyValue(p);
      });
      return o;
    });
  }

  /* --- components: steps ----------------------------------------------- */

  /* An attribute set (or taken off, with null) on a layer, as a step of a group. */
  function attrStep(target, name, value) {
    return function (next, stop) {
      var t = typeof target === "function" ? target() : target;
      if (!t || stampOf(t) === null) return next();
      var before = t.getAttribute(name);
      if (before === value) return next();
      act(
        { op: "attr", at: stampOf(t), name: name, value: value },
        name + " change on " + label(t),
        function (data) {
          remap(data.edits);
          quiet(function () {
            if (value === null) t.removeAttribute(name);
            else t.setAttribute(name, value);
          });
        },
        function (back) {
          remap(back.edits);
          quiet(function () {
            if (before === null) t.removeAttribute(name);
            else t.setAttribute(name, before);
          });
        },
        function () {
          next();
        },
        stop,
      );
    };
  }

  /* Runs steps one after another; then, or fail at the first that fails. */
  function chain(steps, then, fail) {
    var i = 0;
    function next() {
      if (i >= steps.length) return then ? then() : undefined;
      steps[i++](next, function () {
        if (fail) fail();
      });
    }
    next();
  }

  /*
   * Steps that join whatever is being done: inside a group they are more of
   * it; on their own they are a group that becomes part of the step before
   * it in the history, so one Undo takes both back.
   */
  function follow(steps, what, then, fail) {
    if (!steps.length) return then ? then() : undefined;
    if (group) return chain(steps, then, fail);
    var at = log.length;
    runGroup(steps, what, function () {
      mergeInto(at);
      if (then) then();
    });
  }

  /* Folds the history's last step into the one before it, if that was the step at at - 1. */
  function mergeInto(at) {
    if (at < 1 || log.length !== at + 1) return;
    var extra = log.pop();
    log[at - 1].parts = log[at - 1].parts.concat(extra.parts);
  }

  /* The look root had (as lookOf took it), written back where it is lost: a step of a group. */
  function lookStep(root, look) {
    return function (next, stop) {
      var r = typeof root === "function" ? root() : root;
      if (typeof look === "function") look = look();
      if (!r || !look) return next();
      var vars = varsLost(r, look);
      var layers = lookLayers(r);
      var i = 0;
      function one() {
        while (i < layers.length && i < look.layers.length) {
          var layer = layers[i];
          var props = lostOn(layer, look.layers[i]);
          i++;
          if (props.length) return applyInlineProps(layer, props, "look", one, stop);
        }
        next();
      }
      if (vars.length) applyInlineProps(r, vars, "variables", one, stop);
      else one();
    };
  }

  /* --- components: making instances ------------------------------------ */

  /*
   * After a copy is made: a main in it becomes an instance of its name, so
   * there is only ever one main. An instance copied stays an instance.
   * Joins the step that made the copy.
   */
  function instancify(copy, then, fail) {
    var inner = [copy].concat(Array.prototype.slice.call(copy.querySelectorAll("[" + MAIN_ATTR + "]")));
    var steps = [];
    inner.forEach(function (n) {
      if (!isMain(n)) return;
      var name = n.getAttribute(MAIN_ATTR);
      steps.push(attrStep(n, MAIN_ATTR, null));
      steps.push(attrStep(n, INST_ATTR, name));
    });
    follow(steps, "instance of " + label(copy), then, fail);
  }

  /* A main or an instance that lands somewhere new keeps its look, without asking. */
  function keepComponentLook(root, look) {
    follow([lookStep(root, look)], "look of " + label(root), function () {
      message = label(root) + " kept its look here.";
      refresh();
    });
  }

  /* --- components: the linked look and structure ----------------------- */

  /*
   * Each main as it was just before the first edit of a gesture: its look,
   * its markup, and its layers' words and attributes, with its instances'
   * beside them. What the gesture did to a main is handed on once it is over.
   */
  var snaps = null;
  var styled = false;
  var syncing = false;
  var flushing = false;

  /* Attributes an instance's layer may have of its own: its overrides besides its words. */
  var CARRY = ["style", "src", "srcset", "alt", "href", "title"];

  /* The markup, without what an edit of the look or the link changes. */
  function structureOf(root) {
    var c = root.cloneNode(true);
    [c].concat(Array.prototype.slice.call(c.querySelectorAll("*"))).forEach(function (n) {
      n.removeAttribute("style");
      n.removeAttribute(MAIN_ATTR);
      n.removeAttribute(INST_ATTR);
      Array.prototype.slice.call(n.attributes).forEach(function (a) {
        if (a.name.indexOf("data-osp") === 0 || a.name === "contenteditable" || a.name === "spellcheck") n.removeAttribute(a.name);
      });
    });
    return c.outerHTML;
  }

  /* A layer's words, if it is words (and inline marks): its text pieces. */
  function ownWords(n) {
    // A layer with words of its own, and not inside one: a <b> inside a <p> goes with the <p>.
    if (!wordy(n) || (n.parentElement && wordy(n.parentElement))) return null;
    var out = [];
    (function walk(x) {
      for (var c = x.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) out.push(c.data);
        else if (c.nodeType === 1) walk(c);
      }
    })(n);
    return out;
  }

  function wordy(n) {
    if (!textLayer(n)) return false;
    for (var c = n.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && c.data.trim()) return true;
    return false;
  }

  function partsOf(root) {
    var layers = lookLayers(root);
    return {
      layers: layers,
      words: layers.map(function (n) { return ownWords(n); }),
      attrs: layers.map(function (n) {
        var o = {};
        CARRY.forEach(function (a) {
          o[a] = n.getAttribute(a);
        });
        return o;
      }),
    };
  }

  /* Called by act before every edit is sent. */
  function componentsBefore(op) {
    if (syncing || forced || narrow) return;
    if (STYLE_OPS[op]) styled = true;
    if (snaps) return;
    var all = mains();
    if (!all.length) return;
    // Only the mains: an edit to one leaves its instances as they were, to be read after.
    snaps = all.map(function (m) {
      return { main: m, look: linkedLook(m), shape: shapeOf(m), structure: structureOf(m), parts: partsOf(m) };
    });
  }

  /* Undo and redo change the page without act: what was read before is out of date. */
  function componentsReset() {
    if (flushing) return;
    snaps = null;
    styled = false;
  }

  /* Called by act once an edit is on the page: hands it on when the gesture is over. */
  function componentsAfter() {
    if (syncing || !snaps || flushing) return;
    flushing = true;
    setTimeout(componentsFlush, 0);
  }

  function componentsFlush() {
    if (group || busy || editing) return setTimeout(componentsFlush, 30);
    flushing = false;
    var was = snaps;
    var wasStyled = styled;
    snaps = null;
    styled = false;
    if (!was) return;
    var steps = [];
    var told = [];
    var rebuilt = [];
    was.forEach(function (s) {
      if (!s.main.isConnected || !isMain(s.main)) return;
      if (structureOf(s.main) !== s.structure) {
        // Its layers or words changed: each instance is made again from it.
        var look = lookOf(s.main);
        instancesOf(s.main.getAttribute(MAIN_ATTR)).forEach(function (inst) {
          if (shapeOf(inst) !== s.shape || inst.contains(s.main) || s.main.contains(inst)) return;
          var one = { inst: inst, parts: partsOf(inst), look: lookOf(inst) };
          rebuilt.push(inst);
          steps = steps.concat(rebuildSteps(s, one, look));
        });
        return;
      }
      if (!wasStyled) return;
      var now = linkedLook(s.main);
      instancesOf(s.main.getAttribute(MAIN_ATTR)).forEach(function (inst) {
        if (shapeOf(inst) !== s.shape) return;
        var layers = lookLayers(inst);
        var writes = [];
        for (var i = 0; i < layers.length && i < now.length && i < s.look.length; i++) {
          var cs = window.getComputedStyle(layers[i]);
          var props = [];
          for (var p in now[i]) {
            if (now[i][p] === s.look[i][p]) continue;
            // As the main was: it follows. Anything else is its own override.
            if (cs.getPropertyValue(p) === s.look[i][p]) props.push([p, tidy(now[i][p])]);
          }
          if (props.length) writes.push({ el: layers[i], props: props });
        }
        if (writes.length) told.push(inst);
        writes.forEach(function (w) {
          steps.push(function (next, stop) {
            applyInlineProps(w.el, w.props, "component", next, stop);
          });
        });
      });
    });
    if (!steps.length) return;
    syncing = true;
    var at = log.length;
    var picked = targets();
    var copies = [];
    runGroup(steps, "change to the instances", function () {
      mergeInto(at);
      var n = told.length + rebuilt.length;
      message = "Changed " + n + (n === 1 ? " instance" : " instances") + " to match its main.";
      // A selected instance that was made again is selected as its new self.
      if (rebuilt.some(function (r) { return picked.indexOf(r) >= 0; })) {
        selectMany(picked.map(function (p) {
          var k = rebuilt.indexOf(p);
          return k >= 0 && copies[k] ? copies[k] : p;
        }));
      }
      refresh();
    });
    (function wait() {
      if (group) return setTimeout(wait, 30);
      syncing = false;
    })();

    /* A fresh copy of the main after the instance, its overrides on it, the old one gone. */
    function rebuildSteps(s, one, look) {
      var copy = null;
      return [
        function (next, stop) {
          copyTo(s.main, one.inst, "after", function (c) {
            copy = c;
            copies[rebuilt.indexOf(one.inst)] = c;
            next();
          }, stop, "update of " + label(one.inst));
        },
        function (next, stop) {
          // Each layer looks as it did in this instance; one new to the main, as in the main.
          lookStep(function () { return copy; }, function () {
            return {
              vars: one.look.vars,
              layers: lookLayers(s.main).map(function (m, k) {
                var j = s.parts.layers.indexOf(m);
                return j >= 0 && one.look.layers[j] ? one.look.layers[j] : look.layers[k];
              }),
            };
          })(next, stop);
        },
        function (next, stop) {
          chain(carrySteps(s, one, copy), next, stop);
        },
        function (next, stop) {
          selected = one.inst;
          remove(next, stop);
        },
      ];
    }
  }

  /*
   * The instance's own words and attributes, put on the matching layers of
   * its new copy: a layer the main still has is matched by being the same
   * element; a layer new to the main has none yet.
   */
  function carrySteps(s, one, copy) {
    var steps = [];
    var mainNow = lookLayers(s.main);
    var copyNow = lookLayers(copy);
    for (var k = 0; k < mainNow.length && k < copyNow.length; k++) {
      var j = s.parts.layers.indexOf(mainNow[k]);
      if (j < 0) continue;
      var target = copyNow[k];
      var mine = one.parts;
      CARRY.forEach(function (a) {
        if (mine.attrs[j][a] === s.parts.attrs[j][a]) return;
        // Its own styles (and the look written for where it is), property by property.
        if (a === "style") {
          var props = styleDiff(s.parts.attrs[j][a], mine.attrs[j][a]);
          if (props.length) steps.push(inlineStep(target, props, "override"));
        } else steps.push(attrStep(target, a, mine.attrs[j][a]));
      });
      var own = mine.words[j];
      var was = s.parts.words[j];
      if (own && was && JSON.stringify(own) !== JSON.stringify(was)) {
        var have = ownWords(target);
        if (have && have.length === own.length) steps.push(wordsStep(target, own));
      }
    }
    return steps;
  }

  /* The declarations that take style attribute from to to: [property, value], "" to take one out. */
  function styleDiff(from, to) {
    function read(text) {
      var d = document.createElement("div");
      d.setAttribute("style", text || "");
      var o = {};
      for (var i = 0; i < d.style.length; i++) o[d.style[i]] = d.style.getPropertyValue(d.style[i]);
      return o;
    }
    var a = read(from);
    var b = read(to);
    var out = [];
    for (var p in b) if (a[p] !== b[p]) out.push([p, b[p]]);
    for (var q in a) if (!(q in b)) out.push([q, ""]);
    return out;
  }

  /* A layer's words set to pieces, its markup kept: a step. */
  function wordsStep(target, pieces) {
    return function (next, stop) {
      var before = target.innerHTML;
      var after = null;
      act(
        { op: "texts", at: stampOf(target), texts: pieces },
        "text change in " + label(target),
        function (data) {
          remap(data.edits);
          quiet(function () {
            if (after !== null) {
              target.innerHTML = after;
              return;
            }
            var i = 0;
            (function walk(x) {
              for (var c = x.firstChild; c; c = c.nextSibling) {
                if (c.nodeType === 3) c.data = pieces[i++];
                else if (c.nodeType === 1) walk(c);
              }
            })(target);
            after = target.innerHTML;
          });
        },
        function (back) {
          remap(back.edits);
          quiet(function () {
            target.innerHTML = before;
          });
        },
        function () {
          next();
        },
        stop,
      );
    };
  }

  /* --- components: what the panel does --------------------------------- */

  /* Instances' (layer, property) pairs that differ from their main: overrides. */
  function overridesOf(inst) {
    var main = mainNamed(inst.getAttribute(INST_ATTR));
    if (!main || shapeOf(main) !== shapeOf(inst)) return [];
    var want = linkedLook(main);
    var have = linkedLook(inst);
    var layers = lookLayers(inst);
    var out = [];
    for (var i = 0; i < have.length && i < want.length; i++) {
      var props = [];
      for (var p in want[i]) if (want[i][p] !== have[i][p]) props.push([p, tidy(want[i][p])]);
      if (props.length) out.push({ el: layers[i], props: props });
    }
    return out;
  }

  function resetInstance(inst) {
    var list = overridesOf(inst);
    if (!list.length) return;
    runGroup(list.map(function (o) {
      return function (next, stop) {
        applyInlineProps(o.el, o.props, "look", next, stop);
      };
    }), "reset of " + label(inst), function () {
      message = "Reset " + label(inst) + " to its main.";
      refresh();
    });
  }

  function detachInstance(inst) {
    runGroup([attrStep(inst, INST_ATTR, null)], "detach of " + label(inst), function () {
      message = "Detached " + label(inst) + ": it no longer follows its main.";
      refresh();
    });
  }

  function goToMain(inst) {
    var main = mainNamed(inst.getAttribute(INST_ATTR));
    if (!main) return;
    selectMany([main]);
    try {
      main.scrollIntoView({ block: "nearest", inline: "nearest" });
    } catch (e) {}
    refresh();
  }

  function renameComponent(main, name) {
    var old = main.getAttribute(MAIN_ATTR);
    if (!name || name === old) return;
    var steps = [attrStep(main, MAIN_ATTR, name)].concat(instancesOf(old).map(function (inst) {
      return attrStep(inst, INST_ATTR, name);
    }));
    runGroup(steps, "rename of " + old, function () {
      message = "Renamed " + old + " to " + name + ".";
      refresh();
    });
  }

  /* A plain layer again, and its instances with it. */
  function unmakeComponent(main) {
    var name = main.getAttribute(MAIN_ATTR);
    var steps = [attrStep(main, MAIN_ATTR, null)].concat(instancesOf(name).map(function (inst) {
      return attrStep(inst, INST_ATTR, null);
    }));
    runGroup(steps, "removal of " + name, function () {
      message = name + " is a plain layer again, and so are its instances.";
      refresh();
    });
  }

  /* Layers shaped and classed like main that are not components yet: what can be linked to it. */
  function lookAlikes(main) {
    var key = main.tagName + "." + classesOf(main);
    var shape = shapeOf(main);
    return Array.prototype.slice.call(document.querySelectorAll(main.tagName)).filter(function (n) {
      return n !== main && !ours(n) && !main.contains(n) && !n.contains(main) && !componentOf(n) &&
        stampOf(n) !== null && !whyNot(n) && n.tagName + "." + classesOf(n) === key && shapeOf(n) === shape;
    });
  }

  function makeComponent(one) {
    var name = assetName(one, classesOf(one)) || layerName(one) || "Component";
    // One main per name: a second Card is Card 2.
    var base = name;
    for (var k = 2; mainNamed(name); k++) name = base + " " + k;
    runGroup([attrStep(one, MAIN_ATTR, name)], "component " + name, function () {
      var alike = lookAlikes(one);
      message = "Made " + name + " a component. Copies of it are instances.";
      if (alike.length) {
        currentSec = "top";
        ask = {
          sec: "top",
          text: alike.length + (alike.length === 1 ? " more layer looks" : " more layers look") + " like " + name +
            ". Link them as instances? Each keeps how it looks now; what differs from the main counts as its override.",
          choices: [{ label: "Link " + alike.length, run: function () { linkAlikes(name, alike); } }],
        };
      }
      refresh();
    });
  }

  function linkAlikes(name, list) {
    ask = null;
    runGroup(list.map(function (n) {
      return attrStep(n, INST_ATTR, name);
    }), "linking to " + name, function () {
      message = "Linked " + list.length + (list.length === 1 ? " layer" : " layers") + " to " + name + ".";
      refresh();
    });
  }

  /* The component row at the top of the Design tab: make, name, or follow. */
  function componentPanel(one) {
    var box = el("div", "ep-component-box");
    if (isMain(one)) {
      var name = one.getAttribute(MAIN_ATTR);
      var r = el("div", "ep-component");
      r.appendChild(node("span", "ep-kind", icon("component", 14)));
      var input = el("input", "ep-text");
      input.value = name;
      input.setAttribute("aria-label", "Component name");
      input.setAttribute("data-ep-keep", "");
      input.addEventListener("change", function () {
        var v = input.value.trim();
        if (v && v !== name) {
          if (mainNamed(v)) {
            message = "There is already a component called " + v + ".";
            input.value = name;
            return refresh();
          }
          renameComponent(one, v);
        }
      });
      input.addEventListener("keydown", function (event) {
        if (event.key === "Enter") input.blur();
      });
      r.appendChild(input);
      r.appendChild(iconButton("close", "Make it a plain layer again, and its instances with it (removes data-component)", function () {
        unmakeComponent(one);
      }, "ep-icon-small"));
      box.appendChild(r);
      var insts = instancesOf(name);
      var line = el("div", "ep-component-line");
      line.appendChild(el("span", "ep-hint", insts.length ? insts.length + (insts.length === 1 ? " instance" : " instances") : "No instances yet: duplicate it, paste it or add it from Insert"));
      if (insts.length) {
        line.appendChild(actionButton("instance", "Select instances", "Select every instance of " + name, function () {
          selectMany(insts);
          refresh();
        }));
      }
      box.appendChild(line);
      return box;
    }
    if (isInstance(one)) {
      var of = one.getAttribute(INST_ATTR);
      var main = mainNamed(of);
      var head = el("div", "ep-component ep-instance");
      head.appendChild(node("span", "ep-kind", icon("instance", 14)));
      head.appendChild(el("span", "ep-component-name", of));
      head.appendChild(iconButton("unlink", "Detach instance: a plain layer that no longer follows " + of, function () {
        detachInstance(one);
      }, "ep-icon-small"));
      box.appendChild(head);
      var why = !main ? "Its main, " + of + ", is not on this page any more."
        : shapeOf(main) !== shapeOf(one) ? "Its layers no longer match " + of + "'s, so it can't follow the main. Detach it, or make it match."
        : "";
      if (why) {
        box.appendChild(el("p", "ep-why", why));
        return box;
      }
      var over = overridesOf(one);
      var row2 = el("div", "ep-row-btns");
      row2.appendChild(actionButton("component", "Go to main", "Select " + of + "'s main component", function () {
        goToMain(one);
      }));
      if (over.length) {
        var n = 0;
        over.forEach(function (o) {
          n += o.props.length;
        });
        row2.appendChild(actionButton("reload", "Reset overrides", n + (n === 1 ? " style differs" : " styles differ") + " from " + of + ". Make it look exactly like its main again", function () {
          resetInstance(one);
        }));
      }
      box.appendChild(row2);
      return box;
    }
    var make = actionButton("component", "Create component", "Make this a component: copies of it become instances that follow it (data-component)", function () {
      currentSec = "top";
      makeComponent(one);
    });
    make.classList.add("ep-make-component");
    box.appendChild(make);
    return box;
  }
`;
