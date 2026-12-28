import summary from "virtual:archive-summary";
import { initializeApp } from "firebase/app";
import {
  GoogleAuthProvider,
  getAuth,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from "firebase/auth";
import {
  doc,
  getDoc,
  getFirestore,
  setDoc,
  updateDoc,
} from "firebase/firestore";
import { initIdeaPlayground } from "./idea-playground.js";
import {
  animateArchiveMetrics,
  createProjectCard,
  getFavoriteProjectIds,
  renderArchiveMetrics,
  renderArchiveMetricsNote,
} from "./archive-ui.js";

const main = document.querySelector("main");
const menuToggle = document.querySelector(".menu-toggle");
const navLinks = document.querySelector("#nav-links");
const logoutButton = document.querySelector("#logout");
const authGate = document.querySelector("#auth-gate");
const googleLoginButton = document.querySelector("#google-login");
const authMessage = document.querySelector("#auth-message");
const dashboardSection = document.querySelector("#dashboard");
const accountEmailEl = document.querySelector("#account-email");

const titleInput = document.querySelector("#demo-title");
const leaderInput = document.querySelector("#demo-leader");
const yearSelect = document.querySelector("#demo-year");
const schemeSelect = document.querySelector("#demo-scheme");
const statusSelect = document.querySelector("#demo-status");
const campusSelect = document.querySelector("#demo-campus");
const clearFiltersButton = document.querySelector("#clear-demo-filters");
const resultCountEl = document.querySelector("#demo-result-count");
const projectsGrid = document.querySelector("#demo-projects");
const emptyEl = document.querySelector("#demo-empty");
const prevPageButton = document.querySelector("#prev-page");
const nextPageButton = document.querySelector("#next-page");
const retryButton = document.querySelector("#retry-archive");
const favoriteSection = document.querySelector("#favorite-projects");
const favoriteCountEl = document.querySelector("#favorite-projects-count");
const favoriteGrid = document.querySelector("#favorite-projects-grid");
const favoriteEmptyEl = document.querySelector("#favorite-projects-empty");
const favoritePrevButton = document.querySelector("#favorite-prev-page");
const favoriteNextButton = document.querySelector("#favorite-next-page");
const favoriteRetryButton = document.querySelector("#favorite-retry");

const gameLoading = document.querySelector("#game-loading");
const ideaPlayground = document.querySelector("#idea-playground");

const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
document.documentElement.classList.add("has-motion");

const IPB_EMAIL_REGEX = /^[^@\s]+@apps\.ipb\.ac\.id$/i;
const MAX_PROGRESS_BYTES = 750000;
const FAVORITES_PAGE_SIZE = 12;

let currentUser = null;
let currentPage = 1;
let totalPages = 1;
let favoritePage = 1;
let favoriteTotalPages = 1;
let searchTimer = 0;
let archiveAbortController = null;
let favoriteAbortController = null;
let filtersInitialized = false;
let firestoreRevision = 0;
let saveQueue = Promise.resolve();
let saveTimer = 0;
let pendingPlaygroundNavigation = false;

const revealObserver = new IntersectionObserver((entries, observer) => {
  entries.forEach((entry) => {
    if (!entry.isIntersecting) return;
    entry.target.classList.add("is-visible");
    observer.unobserve(entry.target);
  });
}, { threshold: 0.14, rootMargin: "0px 0px -35px 0px" });

document.querySelectorAll("[data-reveal]").forEach((element) => revealObserver.observe(element));

const dashboardMetrics = document.querySelector("#dashboard-metrics");
renderArchiveMetrics(dashboardMetrics, summary.metrics);
dashboardMetrics?.querySelectorAll("[data-reveal]").forEach((element) => revealObserver.observe(element));
animateArchiveMetrics(dashboardMetrics);
renderArchiveMetricsNote(document.querySelector("#dashboard-metrics-note"), summary.metrics);

function closeMenu() {
  navLinks?.classList.remove("open");
  menuToggle?.setAttribute("aria-expanded", "false");
  menuToggle?.setAttribute("aria-label", "Open menu");
}

menuToggle?.addEventListener("click", () => {
  const isOpen = navLinks?.classList.toggle("open") ?? false;
  menuToggle.setAttribute("aria-expanded", String(isOpen));
  menuToggle.setAttribute("aria-label", isOpen ? "Close menu" : "Open menu");
});

document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const link = event.target.closest('a[href^="#"]');
  if (!link) return;
  const target = document.querySelector(link.hash);
  if (!target) return;
  event.preventDefault();
  closeMenu();

  if (target === favoriteSection) fetchFavoriteProjects(1);

  if (target === ideaPlayground && target.hidden) {
    pendingPlaygroundNavigation = true;
    if (window.location.hash !== link.hash) history.pushState(null, "", link.hash);
    gameLoading?.scrollIntoView({ behavior: motionPreference.matches ? "auto" : "smooth", block: "start" });
    return;
  }

  pendingPlaygroundNavigation = false;
  target.scrollIntoView({ behavior: motionPreference.matches ? "auto" : "smooth", block: "start" });
});

function populateSummaryAndFilters() {
  if (filtersInitialized) return;
  filtersInitialized = true;

  const years = Object.keys(summary.years || {}).sort((a, b) => Number(b) - Number(a));

  const appendOptions = (select, values) => {
    if (!select) return;
    values.forEach((value) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = value;
      select.append(option);
    });
  };

  appendOptions(yearSelect, years);
  appendOptions(schemeSelect, summary.schemes || []);
  const stages = summary.stages || [];
  const stageOptions = [];
  if (stages.some((stage) => stage === "pendanaan" || stage === "insentif")) {
    stageOptions.push({ value: "pendanaan", label: "Pendanaan / Insentif" });
  }
  stages.filter((stage) => stage !== "pendanaan" && stage !== "insentif")
    .forEach((stage) => stageOptions.push({
      value: stage,
      label: `${stage.charAt(0).toUpperCase()}${stage.slice(1)}`,
    }));
  stageOptions.forEach(({ value, label }) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    statusSelect?.append(option);
  });
  appendOptions(campusSelect, summary.campuses || []);

  const params = new URLSearchParams(window.location.search);
  if (titleInput) titleInput.value = params.get("title") || params.get("q") || "";
  if (leaderInput && params.get("leader")) leaderInput.value = params.get("leader");
  if (yearSelect && params.get("year") && years.includes(params.get("year"))) {
    yearSelect.value = params.get("year");
  }
  if (schemeSelect && params.get("scheme") && (summary.schemes || []).includes(params.get("scheme"))) {
    schemeSelect.value = params.get("scheme");
  }
  const selectedStatus = params.get("status");
  if (statusSelect && selectedStatus) {
    const normalizedStatus = selectedStatus === "insentif" ? "pendanaan" : selectedStatus;
    if (stageOptions.some(({ value }) => value === normalizedStatus)) statusSelect.value = normalizedStatus;
  }
  if (campusSelect && params.get("university") && (summary.campuses || []).includes(params.get("university"))) {
    campusSelect.value = params.get("university");
  }
  const pageParam = Number(params.get("page"));
  if (Number.isInteger(pageParam) && pageParam > 0) currentPage = pageParam;
}

async function fetchArchive(page = currentPage) {
  if (!currentUser) return;
  currentPage = page;
  archiveAbortController?.abort();
  archiveAbortController = new AbortController();

  if (resultCountEl) resultCountEl.textContent = "Memuat arsip…";
  if (retryButton) retryButton.hidden = true;
  if (prevPageButton) prevPageButton.disabled = true;
  if (nextPageButton) nextPageButton.disabled = true;

  const params = new URLSearchParams();
  const title = titleInput?.value.trim() || "";
  const leader = leaderInput?.value.trim() || "";
  const year = yearSelect?.value || "";
  const scheme = schemeSelect?.value || "";
  const status = statusSelect?.value || "";
  const campus = campusSelect?.value || "";

  if (title) params.set("title", title);
  if (leader) params.set("leader", leader);
  if (year) params.set("year", year);
  if (scheme) params.set("scheme", scheme);
  if (status) params.set("status", status);
  if (campus) params.set("university", campus);
  params.set("page", String(currentPage));

  try {
    const token = await currentUser.getIdToken();
    const response = await fetch(`/api/archive?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: archiveAbortController.signal,
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data?.error || "Gagal memuat data arsip.");
    }

    totalPages = data.pages || 1;
    currentPage = data.page || 1;
    const items = Array.isArray(data.items) ? data.items : [];

    projectsGrid?.replaceChildren(...items.map((item) => createProjectCard(item)));
    if (emptyEl) emptyEl.hidden = items.length > 0;
    if (resultCountEl) {
      resultCountEl.textContent = `${(data.total || 0).toLocaleString("id-ID")} judul ditemukan · Halaman ${currentPage} dari ${totalPages}`;
    }
    if (prevPageButton) prevPageButton.disabled = currentPage <= 1;
    if (nextPageButton) nextPageButton.disabled = currentPage >= totalPages;
  } catch (error) {
    if (error.name === "AbortError") return;
    if (resultCountEl) resultCountEl.textContent = error.message || "Gagal memuat arsip.";
    if (retryButton) retryButton.hidden = false;
  }
}

const debouncedSearch = () => {
  clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => fetchArchive(1), 280);
};

[titleInput, leaderInput].forEach((control) => control?.addEventListener("input", debouncedSearch));
[yearSelect, schemeSelect, statusSelect, campusSelect].forEach((control) => {
  control?.addEventListener("change", () => fetchArchive(1));
});

clearFiltersButton?.addEventListener("click", () => {
  if (titleInput) titleInput.value = "";
  if (leaderInput) leaderInput.value = "";
  if (yearSelect) yearSelect.value = "";
  if (schemeSelect) schemeSelect.value = "";
  if (statusSelect) statusSelect.value = "";
  if (campusSelect) campusSelect.value = "";
  fetchArchive(1);
});

prevPageButton?.addEventListener("click", () => {
  if (currentPage > 1) fetchArchive(currentPage - 1);
});

nextPageButton?.addEventListener("click", () => {
  if (currentPage < totalPages) fetchArchive(currentPage + 1);
});

retryButton?.addEventListener("click", () => fetchArchive(currentPage));

function updateFavoritePagination(ids = getFavoriteProjectIds()) {
  favoriteTotalPages = Math.max(1, Math.ceil(ids.length / FAVORITES_PAGE_SIZE));
  favoritePage = Math.min(favoritePage, favoriteTotalPages);
  if (favoritePrevButton) favoritePrevButton.disabled = favoritePage <= 1;
  if (favoriteNextButton) favoriteNextButton.disabled = ids.length === 0 || favoritePage >= favoriteTotalPages;
}

async function fetchFavoriteProjects(page = favoritePage) {
  if (!currentUser) return;
  const ids = getFavoriteProjectIds();
  favoriteTotalPages = Math.max(1, Math.ceil(ids.length / FAVORITES_PAGE_SIZE));
  favoritePage = Math.max(1, Math.min(page, favoriteTotalPages));
  updateFavoritePagination(ids);
  favoriteAbortController?.abort();
  favoriteAbortController = new AbortController();
  if (favoriteRetryButton) favoriteRetryButton.hidden = true;

  if (!ids.length) {
    favoriteGrid?.replaceChildren();
    if (favoriteEmptyEl) favoriteEmptyEl.hidden = false;
    if (favoriteCountEl) favoriteCountEl.textContent = "0 judul favorit.";
    updateFavoritePagination(ids);
    return;
  }

  if (favoriteCountEl) favoriteCountEl.textContent = "Memuat judul favorit…";
  if (favoriteEmptyEl) favoriteEmptyEl.hidden = true;
  if (favoritePrevButton) favoritePrevButton.disabled = true;
  if (favoriteNextButton) favoriteNextButton.disabled = true;

  const pageIds = ids.slice((favoritePage - 1) * FAVORITES_PAGE_SIZE, favoritePage * FAVORITES_PAGE_SIZE);
  const params = new URLSearchParams();
  pageIds.forEach((id) => params.append("id", id));
  params.set("page", "1");

  try {
    const token = await currentUser.getIdToken();
    const response = await fetch(`/api/archive?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: favoriteAbortController.signal,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error || "Gagal memuat judul favorit.");

    const itemsById = new Map((Array.isArray(data.items) ? data.items : [])
      .map((item) => [String(item.id), item]));
    const items = pageIds.map((id) => itemsById.get(id)).filter(Boolean);
    favoriteGrid?.replaceChildren(...items.map((item) => createProjectCard(item)));
    if (favoriteEmptyEl) {
      favoriteEmptyEl.hidden = items.length > 0;
      if (!items.length) favoriteEmptyEl.textContent = "Judul favorit tidak ditemukan lagi di arsip.";
    }
    if (favoriteCountEl) {
      favoriteCountEl.textContent = `${ids.length.toLocaleString("id-ID")} judul dibintangi · Halaman ${favoritePage} dari ${favoriteTotalPages}`;
    }
  } catch (error) {
    if (error.name === "AbortError") return;
    if (favoriteCountEl) favoriteCountEl.textContent = error.message || "Gagal memuat judul favorit.";
    if (favoriteRetryButton) favoriteRetryButton.hidden = false;
  } finally {
    updateFavoritePagination();
  }
}

favoritePrevButton?.addEventListener("click", () => {
  if (favoritePage > 1) fetchFavoriteProjects(favoritePage - 1);
});

favoriteNextButton?.addEventListener("click", () => {
  if (favoritePage < favoriteTotalPages) fetchFavoriteProjects(favoritePage + 1);
});

favoriteRetryButton?.addEventListener("click", () => fetchFavoriteProjects(favoritePage));

window.addEventListener("pkm-favorites-changed", () => {
  const ids = getFavoriteProjectIds();
  updateFavoritePagination(ids);
  if (!ids.length) {
    favoriteGrid?.replaceChildren();
    if (favoriteEmptyEl) favoriteEmptyEl.hidden = false;
    if (favoriteCountEl) favoriteCountEl.textContent = "0 judul favorit.";
  }
  const bounds = favoriteSection?.getBoundingClientRect();
  if (bounds && bounds.height > 0 && bounds.top < window.innerHeight && bounds.bottom > 0) {
    fetchFavoriteProjects(favoritePage);
  }
});

function setAuthenticatedUI(user) {
  const isAuthed = Boolean(user);
  if (main) main.dataset.page = isAuthed ? "dashboard" : "auth";
  if (authGate) authGate.hidden = isAuthed;
  if (dashboardSection) dashboardSection.hidden = !isAuthed;
  if (logoutButton) logoutButton.hidden = !isAuthed;
  if (navLinks) navLinks.hidden = !isAuthed;
  if (menuToggle) menuToggle.hidden = !isAuthed;

  if (isAuthed && accountEmailEl) {
    const label = document.createElement("strong");
    label.textContent = user.email || "";
    accountEmailEl.replaceChildren("Masuk sebagai ", label, " · Arsip PKM & progres Idea Playground terhubung ke akunmu.");
  }
}

async function writeProgressToFirestore(db, uid, serialized) {
  if (new Blob([serialized]).size > MAX_PROGRESS_BYTES) {
    throw new Error("Ukuran progres melebihi batas penyimpanan akun.");
  }
  const userRef = doc(db, "users", uid);
  if (firestoreRevision === 0) {
    try {
      await setDoc(userRef, { progress: serialized, revision: 1 });
      firestoreRevision = 1;
      return;
    } catch {
      const snap = await getDoc(userRef);
      if (snap.exists()) {
        firestoreRevision = Number(snap.data().revision) || 1;
      } else {
        throw new Error("Gagal membuat data progres di akun.");
      }
    }
  }

  const nextRevision = firestoreRevision + 1;
  try {
    await updateDoc(userRef, { progress: serialized, revision: nextRevision });
    firestoreRevision = nextRevision;
  } catch {
    const snap = await getDoc(userRef);
    const serverRevision = snap.exists() ? Number(snap.data().revision) || 0 : 0;
    if (serverRevision > 0 && serverRevision !== firestoreRevision) {
      firestoreRevision = serverRevision;
      await updateDoc(userRef, { progress: serialized, revision: firestoreRevision + 1 });
      firestoreRevision += 1;
    } else {
      throw new Error("Gagal menyimpan progres ke akun.");
    }
  }
}

async function setupPlaygroundForUser(db, user) {
  if (gameLoading) gameLoading.hidden = false;
  if (ideaPlayground) {
    ideaPlayground.hidden = false;
    ideaPlayground.inert = true;
    ideaPlayground.setAttribute("aria-busy", "true");
  }
  if (ideaPlayground && (pendingPlaygroundNavigation || window.location.hash === "#idea-playground")) {
    pendingPlaygroundNavigation = false;
    requestAnimationFrame(() => {
      ideaPlayground.scrollIntoView({ behavior: motionPreference.matches ? "auto" : "smooth", block: "start" });
    });
  }

  let initialProgress = null;
  let defaultNote = "Progres dan ide tersimpan di akun Google IPB milikmu. Saran permainan bukan penilaian resmi seleksi.";
  firestoreRevision = 0;

  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    if (snap.exists()) {
      const data = snap.data();
      firestoreRevision = Number(data.revision) || 0;
      if (typeof data.progress === "string") initialProgress = data.progress;
    }
  } catch (error) {
    console.error("Failed to load Firestore progress:", error);
    defaultNote = "Gagal memuat progres dari server; menggunakan penyimpanan lokal sementara.";
    initialProgress = undefined;
  }

  const enqueueSave = (serialized) => {
    saveQueue = saveQueue
      .catch(() => {})
      .then(() => writeProgressToFirestore(db, user.uid, serialized));
    return saveQueue;
  };

  initIdeaPlayground({
    initialProgress,
    defaultNote,
    saveProgress(serialized) {
      clearTimeout(saveTimer);
      return new Promise((resolve, reject) => {
        saveTimer = window.setTimeout(() => {
          enqueueSave(serialized).then(resolve, reject);
        }, 500);
      });
    },
    async clearProgress(emptySerialized) {
      clearTimeout(saveTimer);
      await enqueueSave(emptySerialized);
    },
  });

  if (gameLoading) gameLoading.hidden = true;
  if (ideaPlayground) {
    ideaPlayground.inert = false;
    ideaPlayground.removeAttribute("aria-busy");
  }
}

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const isFirebaseConfigured = Object.values(firebaseConfig).every((val) => typeof val === "string" && val.trim().length > 0);

if (!isFirebaseConfigured) {
  setAuthenticatedUI(null);
  if (authMessage) {
    authMessage.textContent = "Login kampus belum dikonfigurasi. Lengkapi variabel VITE_FIREBASE_* di file .env.";
  }
  if (googleLoginButton) googleLoginButton.disabled = true;
} else {
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ hd: "apps.ipb.ac.id", prompt: "select_account" });

  getRedirectResult(auth).catch((error) => {
    console.error("Google redirect sign-in error:", error);
    if (authMessage) {
      authMessage.textContent = `Gagal masuk dengan Google IPB (${error.code || "redirect-error"}).`;
    }
    if (googleLoginButton) googleLoginButton.disabled = false;
  });

  googleLoginButton?.addEventListener("click", async () => {
    googleLoginButton.disabled = true;
    if (authMessage) authMessage.textContent = "Membuka jendela masuk Google IPB…";
    try {
      await signInWithPopup(auth, provider);
    } catch (error) {
      console.error("Google sign-in error:", error);
      if (error.code === "auth/popup-blocked") {
        if (authMessage) authMessage.textContent = "Pop-up diblokir browser. Mengalihkan ke halaman masuk Google…";
        try {
          await signInWithRedirect(auth, provider);
        } catch (redirectError) {
          console.error("Google redirect sign-in error:", redirectError);
          if (authMessage) {
            authMessage.textContent = `Gagal mengalihkan masuk Google (${redirectError.code || "redirect-error"}).`;
          }
          googleLoginButton.disabled = false;
        }
        return;
      }
      if (authMessage) {
        const errorMessages = {
          "auth/popup-closed-by-user": "Proses masuk dibatalkan. Silakan coba lagi.",
          "auth/cancelled-popup-request": "Permintaan masuk sebelumnya dibatalkan. Silakan coba lagi.",
          "auth/unauthorized-domain": `Domain "${window.location.hostname}" belum terdaftar di Firebase Authentication → Authorized domains.`,
          "auth/operation-not-allowed": "Login Google belum diaktifkan di Firebase Console → Authentication → Sign-in method.",
          "auth/invalid-api-key": "Konfigurasi VITE_FIREBASE_API_KEY di .env tidak valid.",
          "auth/network-request-failed": "Koneksi jaringan gagal. Periksa internet lalu coba lagi.",
        };
        authMessage.textContent = errorMessages[error.code]
          || `Gagal masuk dengan Google IPB (${error.code || "unknown"}).`;
      }
      googleLoginButton.disabled = false;
    }
  });

  logoutButton?.addEventListener("click", async () => {
    await signOut(auth);
  });

  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      currentUser = null;
      setAuthenticatedUI(null);
      if (googleLoginButton) googleLoginButton.disabled = false;
      if (authMessage) authMessage.textContent = "Silakan masuk dengan akun Google @apps.ipb.ac.id.";
      return;
    }

    if (!user.emailVerified || !IPB_EMAIL_REGEX.test(user.email || "")) {
      await signOut(auth);
      currentUser = null;
      setAuthenticatedUI(null);
      if (googleLoginButton) googleLoginButton.disabled = false;
      if (authMessage) authMessage.textContent = "Akses ditolak: gunakan akun Google @apps.ipb.ac.id yang terverifikasi.";
      return;
    }

    currentUser = user;
    setAuthenticatedUI(user);
    updateFavoritePagination();
    if (window.location.hash === "#favorite-projects") fetchFavoriteProjects(1);
    populateSummaryAndFilters();
    fetchArchive(currentPage);
    await setupPlaygroundForUser(db, user);
  }, (error) => {
    console.error("Firebase auth state error:", error);
    if (authMessage) {
      authMessage.textContent = `Gagal memeriksa sesi Google IPB (${error.code || "auth-state-error"}).`;
    }
    if (googleLoginButton) googleLoginButton.disabled = false;
  });
}
