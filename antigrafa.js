/* ============================================================================
   antigrafa.js — κοινό αρχείο αντιγράφων ασφαλείας στο Google Drive του χρήστη
   Έκδοση 2 (ΦωτοΜέτρα 2.9.11) — με τις δικλείδες ασφαλείας του Δρομολογίου 33.1
   © 2026 Ανδρέας Μ. Γλεντζάκης (Andreas M. Glentzakis). Με την επιφύλαξη
   παντός δικαιώματος. All rights reserved.
   ----------------------------------------------------------------------------
   ΤΙ ΑΛΛΑΖΕΙ ΑΠΟ ΤΗΝ ΕΚΔΟΣΗ 1 — οι τρεις δικλείδες που έλειπαν και κόστισαν
   τα δεδομένα του Δρομολογίου:

     1. ΠΟΤΕ αντίγραφο με 0 εγγραφές. Σταματάει πριν ανέβει.
     2. Αν το νέο έχει ΛΙΓΟΤΕΡΕΣ εγγραφές από αυτό που αντικαθιστά, το παλιό
        φυλάγεται ΠΡΩΤΑ ως «…-prin-ΩΩΛΛΔΔ.json». Αν δεν φυλαχτεί, δεν γράφεται
        τίποτα.
     3. Αν η εφαρμογή είναι άδεια και στο Drive υπάρχουν αντίγραφα, δεν
        ανεβαίνει τίποτα: το connect() γυρίζει "restore" για να ανοίξει η
        Επαναφορά.

   Επίσης: ανέβασμα με συνέχιση (resumable), ώστε να περνούν και αρχεία
   πολλών δεκάδων MB — το παλιό multipart κόβεται στα 5 MB.

   ΧΡΗΣΗ
     Antigrafa.init({
       app:      "fotometra",                     // αναγνωριστικό εφαρμογής
       parent:   "GlenApps",                      // κοινός φάκελος (προαιρετικό)
       folder:   "ΦωτοΜέτρα",                     // υποφάκελος της εφαρμογής
       prefix:   "fotometra-antigrafo",           // πρόθεμα ονόματος αρχείου
       clientId: "...apps.googleusercontent.com",
       getData:  async () => ({...}) | Blob,      // τι ανεβαίνει
       count:    (obj|text) => αριθμός εγγραφών,  // για τις δικλείδες
       setData:  async (obj) => true,             // τι γίνεται στην επαναφορά
       onState:  st => {...}
     });

     Antigrafa.connect()    σύνδεση· → true | "restore" | "empty" | false
     Antigrafa.signOut()
     Antigrafa.changed()    το καλεί η εφαρμογή σε κάθε αλλαγή
     Antigrafa.uploadNow()  → true | "empty" | false
     Antigrafa.list()       → [{id,name,date,n,prin}]
     Antigrafa.restore(id)
     Antigrafa.state        {ready,signedIn,busy,pending,last,error}

   Δικαίωμα μόνο drive.file: η εφαρμογή βλέπει αποκλειστικά τα αρχεία που
   έφτιαξε η ίδια, ποτέ τα υπόλοιπα αρχεία του χρήστη.
   ========================================================================== */
(function (global) {
  "use strict";

  var GIS = "https://accounts.google.com/gsi/client";
  var API = "https://www.googleapis.com/drive/v3";
  var UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
  var SCOPE = "https://www.googleapis.com/auth/drive.file";
  var FOLDER_MIME = "application/vnd.google-apps.folder";

  var AUTO_DELAY = 8000;     // παύση πριν το αυτόματο ανέβασμα
  var KEEP_FULL = 7;         // πόσα κανονικά αντίγραφα κρατάμε
  var KEEP_PRIN = 10;        // πόσα «πριν» κρατάμε
  var PRIN_DAYS = 30;        // πόσες μέρες ζουν τα «πριν»

  var cfg = null, tokenClient = null, token = null, tokenExp = 0;
  var folderId = null, autoTimer = null, scriptLoading = null;

  var state = {
    ready: false, signedIn: false, busy: false,
    pending: false, last: null, error: ""
  };

  /* ---------- μικρά βοηθητικά ---------- */
  function lsGet(k, d) {
    try { var v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); }
    catch (e) { return d; }
  }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function key(s) { return "antigrafa." + (cfg ? cfg.app : "app") + "." + s; }
  function emit() { if (cfg && cfg.onState) { try { cfg.onState(state); } catch (e) {} } }
  function fail(msg) { state.error = msg || ""; state.busy = false; emit(); return false; }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function today() {
    var d = new Date();
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }
  function clock() {
    var d = new Date();
    return pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  }
  function fileName() { return cfg.prefix + "-" + today() + ".json"; }
  function prinName(base) { return base.replace(/\.json$/, "") + "-prin-" + clock() + ".json"; }
  function isPrin(name) { return /-prin-\d{6}\.json$/.test(name || ""); }

  /* ---------- φόρτωση της βιβλιοθήκης σύνδεσης ---------- */
  function loadGis() {
    if (global.google && global.google.accounts && global.google.accounts.oauth2) {
      state.ready = true; return Promise.resolve(true);
    }
    if (scriptLoading) return scriptLoading;
    scriptLoading = new Promise(function (res) {
      var s = document.createElement("script");
      s.src = GIS; s.async = true; s.defer = true;
      s.onload = function () { res(true); };
      s.onerror = function () { res(false); };
      document.head.appendChild(s);
    }).then(function (ok) {
      state.ready = ok;
      if (!ok) state.error = "Δεν φόρτωσε η σύνδεση με Google.";
      emit();
      return ok;
    });
    return scriptLoading;
  }

  function ensureClient() {
    return loadGis().then(function (ok) {
      if (!ok) return null;
      if (tokenClient) return tokenClient;
      tokenClient = global.google.accounts.oauth2.initTokenClient({
        client_id: cfg.clientId, scope: SCOPE, callback: function () {}
      });
      return tokenClient;
    });
  }

  /* Η σιωπηλή ανανέωση διακριτικού ανοίγει ΠΡΑΓΜΑΤΙΚΟ παραθυράκι της Google που
     αναβοσβήνει. Γι' αυτό: μετά από αποτυχημένη σιωπηλή προσπάθεια δεν
     ξαναδοκιμάζουμε για 12 ώρες, και ποτέ δεν τη ζητάμε «για καλό και για κακό».
     Μόνο όταν υπάρχει πραγματικό ανέβασμα να γίνει. */
  function silentBlocked() { return Date.now() < (lsGet(key("silentBlock"), 0) || 0); }
  function blockSilent(hours) { lsSet(key("silentBlock"), Date.now() + hours * 3600000); }
  function clearSilentBlock() { lsSet(key("silentBlock"), 0); }

  /* interactive=false: δοκιμάζει σιωπηλά· δεν ανοίγει ποτέ οθόνη σύνδεσης μόνο του. */
  function getToken(interactive) {
    if (token && Date.now() < tokenExp - 60000) return Promise.resolve(token);
    if (!interactive && silentBlocked()) return Promise.resolve(null);
    return ensureClient().then(function (tc) {
      if (!tc) return null;
      return new Promise(function (res) {
        var done = false;
        tc.callback = function (resp) {
          done = true;
          if (resp && resp.access_token) {
            token = resp.access_token;
            tokenExp = Date.now() + ((resp.expires_in || 3600) * 1000);
            state.signedIn = true; state.error = "";
            lsSet(key("signed"), true); clearSilentBlock(); emit(); res(token);
          } else {
            if (interactive) state.error = "Η σύνδεση δεν ολοκληρώθηκε.";
            else blockSilent(12);
            res(null);
          }
        };
        tc.error_callback = function () { done = true; if (!interactive) blockSilent(12); res(null); };
        try { tc.requestAccessToken({ prompt: interactive ? "" : "none" }); }
        catch (e) { res(null); }
        setTimeout(function () { if (!done) res(null); }, interactive ? 120000 : 8000);
      });
    });
  }

  /* ---------- κλήσεις στο Drive ---------- */
  function api(path, opts) {
    opts = opts || {};
    opts.headers = opts.headers || {};
    opts.headers.Authorization = "Bearer " + token;
    return fetch(path, opts).then(function (r) {
      if (!r.ok) {
        if (r.status === 401 || r.status === 403) { token = null; tokenExp = 0; }
        return r.text().then(function (t) {
          throw new Error("Drive " + r.status + " " + String(t).slice(0, 120));
        });
      }
      return r.status === 204 ? null : r.json();
    });
  }

  /* Φάκελος: «GlenApps» → υποφάκελος της εφαρμογής. Ψάχνει πάντα στο Drive·
     το αποθηκευμένο αναγνωριστικό είναι μόνο εφεδρικό. */
  function findOrMakeFolder(name, parentId) {
    var q = "mimeType='" + FOLDER_MIME + "' and name='" + String(name).replace(/'/g, "\\'") +
            "' and trashed=false" + (parentId ? " and '" + parentId + "' in parents" : "");
    return api(API + "/files?q=" + encodeURIComponent(q) + "&fields=files(id,name)&pageSize=10")
      .then(function (r) {
        if (r && r.files && r.files.length) return r.files[0].id;
        var meta = { name: name, mimeType: FOLDER_MIME };
        if (parentId) meta.parents = [parentId];
        return api(API + "/files?fields=id", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(meta)
        }).then(function (f) { return f.id; });
      });
  }

  function ensureFolder() {
    if (folderId) return Promise.resolve(folderId);
    var chain = cfg.parent ? findOrMakeFolder(cfg.parent, null) : Promise.resolve(null);
    return chain.then(function (pid) {
      return findOrMakeFolder(cfg.folder, pid);
    }).then(function (id) {
      folderId = id; lsSet(key("folderId"), id); return id;
    }).catch(function (e) {
      var cached = lsGet(key("folderId"), null);
      if (cached) { folderId = cached; return cached; }
      throw e;
    });
  }

  /* Λίστα αντιγράφων. Το πλήθος εγγραφών το κρατάμε στο ίδιο το αρχείο
     (appProperties.n) ώστε να μη χρειάζεται να κατεβεί για να συγκριθεί. */
  function listFiles() {
    return ensureFolder().then(function (id) {
      var q = "'" + id + "' in parents and trashed=false";
      return api(API + "/files?q=" + encodeURIComponent(q) +
        "&orderBy=modifiedTime desc&pageSize=100" +
        "&fields=files(id,name,modifiedTime,size,appProperties)");
    }).then(function (r) {
      return ((r && r.files) || []).map(function (f) {
        var n = f.appProperties && f.appProperties.n;
        return {
          id: f.id, name: f.name, date: f.modifiedTime, size: +(f.size || 0),
          n: (n == null || n === "") ? null : +n,     // null = άγνωστο
          prin: isPrin(f.name)
        };
      });
    });
  }

  /* Ανέβασμα με συνέχιση — αντέχει μεγάλα αρχεία (το multipart κόβεται στα 5 MB). */
  function uploadResumable(blob, meta, fileId) {
    var url = UPLOAD + (fileId ? "/" + fileId : "") + "?uploadType=resumable&fields=id,name";
    return fetch(url, {
      method: fileId ? "PATCH" : "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json; charset=UTF-8"
      },
      body: JSON.stringify(meta)
    }).then(function (r) {
      if (!r.ok) return r.text().then(function (t) {
        throw new Error("Drive " + r.status + " " + String(t).slice(0, 120));
      });
      var loc = r.headers.get("Location");
      if (!loc) throw new Error("Το Drive δεν έδωσε διεύθυνση ανεβάσματος.");
      return fetch(loc, { method: "PUT", body: blob });
    }).then(function (r) {
      if (!r.ok) return r.text().then(function (t) {
        throw new Error("Drive " + r.status + " " + String(t).slice(0, 120));
      });
      return r.json();
    });
  }

  /* Αντιγράφει το υπάρχον αρχείο σε «…-prin-ΩΩΛΛΔΔ.json» πριν γραφτεί από πάνω. */
  function keepBefore(file) {
    return api(API + "/files/" + file.id + "/copy?fields=id,name", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: prinName(file.name),
        parents: [folderId],
        appProperties: { n: String(file.n == null ? "" : file.n) }
      })
    });
  }

  /* Καθάρισμα: κρατάμε KEEP_FULL κανονικά και KEEP_PRIN «πριν» (έως PRIN_DAYS). */
  function tidy(files) {
    var full = [], prin = [], i, kill = [];
    for (i = 0; i < files.length; i++) (files[i].prin ? prin : full).push(files[i]);
    kill = kill.concat(full.slice(KEEP_FULL));
    var lim = Date.now() - PRIN_DAYS * 864e5;
    for (i = 0; i < prin.length; i++) {
      if (i >= KEEP_PRIN || new Date(prin[i].date).getTime() < lim) kill.push(prin[i]);
    }
    if (!kill.length) return Promise.resolve();
    return Promise.all(kill.map(function (f) {
      return api(API + "/files/" + f.id, { method: "DELETE" }).catch(function () {});
    }));
  }

  /* ---------- δημόσιες λειτουργίες ---------- */
  var Antigrafa = {
    state: state,

    init: function (c) {
      cfg = c;
      if (!cfg.count) cfg.count = function () { return null; };
      state.last = lsGet(key("last"), null);
      state.pending = lsGet(key("pending"), false);
      /* ΔΕΝ ζητάμε διακριτικό στο ξεκίνημα: θα άνοιγε παραθυράκι Google σε κάθε
         άνοιγμα της εφαρμογής, χωρίς να υπάρχει καν κάτι να ανέβει. Η κατάσταση
         «συνδεδεμένο» διαβάζεται από την αποθήκη· το διακριτικό ζητείται μόνο
         τη στιγμή που χρειάζεται πραγματικά. */
      state.signedIn = !!lsGet(key("signed"), false);
      loadGis();
      return Antigrafa;
    },

    /* Σύνδεση. ΔΙΚΛΕΙΔΑ 3: άδεια εφαρμογή + υπάρχουν αντίγραφα → "restore". */
    connect: function () {
      state.busy = true; state.error = ""; emit();
      return getToken(true).then(function (t) {
        if (!t) { state.busy = false; return fail(state.error || "Η σύνδεση δεν ολοκληρώθηκε."); }
        return Promise.resolve(cfg.getData()).then(function (data) {
          var n = cfg.count(data);
          return listFiles().then(function (files) {
            state.busy = false; emit();
            var real = files.filter(function (f) { return !f.prin; });
            if ((n === 0) && real.length) return "restore";
            if (n === 0) return "empty";
            return Antigrafa.uploadNow();
          });
        });
      }).catch(function (e) { return fail(String(e.message || e)); });
    },

    signOut: function () {
      try {
        if (token && global.google && global.google.accounts && global.google.accounts.oauth2) {
          global.google.accounts.oauth2.revoke(token, function () {});
        }
      } catch (e) {}
      token = null; tokenExp = 0; folderId = null;
      state.signedIn = false; state.error = "";
      lsSet(key("signed"), false); emit();
    },

    changed: function () {
      state.pending = true; lsSet(key("pending"), true); emit();
      if (autoTimer) clearTimeout(autoTimer);
      autoTimer = setTimeout(function () { Antigrafa.uploadNow(true); }, AUTO_DELAY);
    },

    /* auto=true: σιωπηλό — δεν ανοίγει ποτέ οθόνη σύνδεσης μόνο του. */
    uploadNow: function (auto) {
      if (!cfg) return Promise.resolve(false);
      if (state.busy) return Promise.resolve(false);
      state.busy = true; state.error = ""; emit();

      /* ΔΙΚΛΕΙΔΑ 1 — ποτέ άδειο αντίγραφο. Ελέγχεται ΠΡΙΝ τη σύνδεση, ώστε να μην
         ανοίγει παράθυρο Google για να ανεβεί το τίποτα. */
      return Promise.resolve(cfg.getData()).then(function (data) {
        var n = cfg.count(data);
        if (n === 0) { state.busy = false; emit(); return "empty"; }

        return getToken(!auto).then(function (t) {
          if (!t) { state.busy = false; state.signedIn = false; emit(); return false; }

          var blob = (data instanceof Blob) ? data
            : (data && data.blob instanceof Blob) ? data.blob
            : new Blob([typeof data === "string" ? data : JSON.stringify(data)],
                       { type: "application/json" });
          var name = fileName();

          return listFiles().then(function (files) {
            var same = null, i;
            for (i = 0; i < files.length; i++) if (files[i].name === name) { same = files[i]; break; }

            /* ΔΙΚΛΕΙΔΑ 2 — αν το νέο έχει λιγότερα (ή το παλιό είναι άγνωστο),
               φυλάγουμε ΠΡΩΤΑ το παλιό. Αν δεν φυλαχτεί, δεν γράφουμε τίποτα. */
            var needKeep = !!(same && (same.n == null || n < same.n));
            var step = needKeep
              ? keepBefore(same).catch(function (e) {
                  throw new Error("Δεν φυλάχτηκε το προηγούμενο αντίγραφο — δεν γράφτηκε τίποτα. " +
                                  String(e.message || e));
                })
              : Promise.resolve(null);

            return step.then(function () {
              var meta = same
                ? { appProperties: { n: String(n) } }
                : { name: name, parents: [folderId], appProperties: { n: String(n) } };
              return uploadResumable(blob, meta, same ? same.id : null);
            }).then(function (res) {
              return listFiles().then(function (after) {
                return tidy(after).then(function () { return res; });
              });
            });
          }).then(function () {
            state.busy = false; state.pending = false;
            state.last = new Date().toISOString();
            lsSet(key("pending"), false); lsSet(key("last"), state.last);
            emit();
            return true;
          });
        });
      }).catch(function (e) { return fail(String(e.message || e)); });
    },


    list: function () {
      state.busy = true; state.error = ""; emit();
      return getToken(true).then(function (t) {
        if (!t) { state.busy = false; emit(); return []; }
        return listFiles().then(function (files) {
          state.busy = false; emit(); return files;
        });
      }).catch(function (e) { fail(String(e.message || e)); return []; });
    },

    restore: function (fileId) {
      state.busy = true; state.error = ""; emit();
      return getToken(true).then(function (t) {
        if (!t) { state.busy = false; emit(); return false; }
        return fetch(API + "/files/" + fileId + "?alt=media",
          { headers: { Authorization: "Bearer " + token } })
          .then(function (r) { return r.text(); })
          .then(function (text) {
            var data;
            try { data = JSON.parse(text); }
            catch (e) { return fail("Το αρχείο δεν διαβάστηκε."); }
            return Promise.resolve(cfg.setData(data)).then(function (ok) {
              state.busy = false; emit();
              return !!ok;
            });
          });
      }).catch(function (e) { return fail(String(e.message || e)); });
    }
  };

  global.Antigrafa = Antigrafa;
})(window);
