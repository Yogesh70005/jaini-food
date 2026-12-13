"use strict";

const BrewAndBite = (() => {
  const state = {
    dishes: [],
    settings: {},
    user: null,
    csrf: "",
    cart: loadCart()
  };

  const qs = (selector, root = document) => root.querySelector(selector);
  const qsa = (selector, root = document) => [...root.querySelectorAll(selector)];

  function loadCart() {
    try {
      const value = JSON.parse(localStorage.getItem("brew-bite-cart") || "[]");
      return Array.isArray(value) ? value.filter(item => Number.isInteger(item.id) && item.qty > 0 && item.qty <= 20) : [];
    } catch {
      return [];
    }
  }

  function saveCart() {
    localStorage.setItem("brew-bite-cart", JSON.stringify(state.cart));
    renderCartCount();
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, char => ({
      "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#039;"
    }[char]));
  }

  function money(value) {
    return `₹${Math.round(value)}`;
  }

  function showToast(message) {
    const toast = qs("#toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => toast.classList.remove("show"), 2600);
  }

  async function api(path, options = {}) {
    const method = options.method || "GET";
    const headers = new Headers(options.headers || {});
    if (method !== "GET" && method !== "HEAD") {
      if (!state.csrf) {
        const tokenResponse = await fetch("/api/csrf-token", { credentials:"same-origin" });
        state.csrf = (await tokenResponse.json()).token;
      }
      headers.set("X-CSRF-Token", state.csrf);
    }
    if (options.body && !(options.body instanceof FormData) && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    let response = await fetch(path, { ...options, method, headers, credentials:"same-origin" });
    let data = {};
    try { data = await response.json(); } catch {}
    if (response.status === 403 && data.error === "Invalid CSRF token.") {
      const tokenResponse = await fetch("/api/csrf-token", { credentials:"same-origin" });
      state.csrf = (await tokenResponse.json()).token;
      headers.set("X-CSRF-Token", state.csrf);
      response = await fetch(path, { ...options, method, headers, credentials:"same-origin" });
      data = {};
      try { data = await response.json(); } catch {}
    }
    if (!response.ok) throw new Error(data.error || "Request failed.");
    return data;
  }

  async function loadSettings() {
    try {
      const data = await api("/api/settings");
      state.settings = data.settings;
      qsa("[data-setting]").forEach(element => {
        const value = state.settings[element.dataset.setting];
        if (value) element.textContent = value;
      });
      qsa("[data-setting-href]").forEach(element => {
        const value = state.settings[element.dataset.settingHref];
        if (value) element.href = element.dataset.hrefPrefix + value.replace(/^\+/, "");
      });
      const title = state.settings.cafe_name;
      if (title && document.title.includes("Jaini Food")) {
        document.title = document.title.replace("Jaini Food", title);
      }
    } catch (error) {
      console.warn(error.message);
    }
  }

  async function loadDishes() {
    const data = await api("/api/dishes");
    state.dishes = data.dishes;
    return state.dishes;
  }

  async function loadUser() {
    try {
      const data = await api("/api/auth/me");
      state.user = data.user;
    } catch {
      state.user = null;
    }
    renderHeader();
    return state.user;
  }

  function cartCount() {
    return state.cart.reduce((count, item) => count + item.qty, 0);
  }

  function cartTotal() {
    return state.cart.reduce((total, entry) => {
      const dish = state.dishes.find(item => item.id === entry.id);
      return total + (dish ? dish.price * entry.qty : 0);
    }, 0);
  }

  function addToCart(id) {
    const entry = state.cart.find(item => item.id === id);
    if (entry) entry.qty = Math.min(20, entry.qty + 1);
    else state.cart.push({ id, qty:1 });
    saveCart();
    showToast("Added to your cart");
  }

  function updateCart(id, change) {
    const entry = state.cart.find(item => item.id === id);
    if (!entry) return;
    entry.qty = Math.min(20, entry.qty + change);
    state.cart = state.cart.filter(item => item.qty > 0);
    saveCart();
  }

  function removeFromCart(id) {
    state.cart = state.cart.filter(item => item.id !== id);
    saveCart();
  }

  function clearCart() {
    state.cart = [];
    saveCart();
  }

  function renderCartCount() {
    qsa("[data-cart-count]").forEach(element => element.textContent = cartCount());
  }

  function renderHeader() {
    const header = qs("[data-site-header]");
    if (!header) return;
    const adminLink = state.user?.role === "owner"
      ? '<a href="/admin">Admin</a>'
      : "";
    header.innerHTML = `
      <header class="site-header" id="siteHeader">
        <div class="container header-inner">
          <a class="brand" href="/"><span class="brand-mark">JF</span><span><strong data-setting="cafe_name">Jaini Food</strong><small>Cafe · Nimbahera</small></span></a>
          <nav class="desktop-nav" id="desktopNav" aria-label="Main navigation">
            <a href="/">Home</a><a href="/menu">Menu</a><a href="/about">About</a><a href="/gallery">Gallery</a><a href="/reservation">Reserve</a><a href="/login">Login</a>${adminLink}
          </nav>
          <div class="header-actions">
            <a class="header-link account-link" href="/login"><span>${state.user ? escapeHtml(state.user.name) : "Login"}</span></a>
            <a class="header-link" href="/cart"><span>Cart</span><b data-cart-count>0</b></a>
            <button class="menu-toggle" type="button" aria-label="Toggle navigation" aria-expanded="false"><span></span><span></span><span></span></button>
          </div>
        </div>
      </header>
    `;
    const path = location.pathname.replace(/\/$/, "") || "/";
    qsa(".desktop-nav a", header).forEach(link => {
      if (link.getAttribute("href") === path) link.classList.add("active");
    });
    const toggle = qs(".menu-toggle", header);
    toggle.addEventListener("click", () => {
      const open = qs("#desktopNav", header).classList.toggle("open");
      toggle.setAttribute("aria-expanded", open);
    });
    renderCartCount();
  }

  function renderFooter() {
    const footer = qs("[data-site-footer]");
    if (!footer) return;
    footer.innerHTML = `
      <footer class="site-footer">
        <div class="container">
          <div class="footer-grid">
            <div><a class="brand" href="/"><span class="brand-mark">JF</span><span><strong data-setting="cafe_name">Jaini Food</strong><small>Cafe · Nimbahera</small></span></a><p data-setting="tagline"></p></div>
            <div><h3>Explore</h3><a href="/menu">Menu</a><a href="/about">About</a><a href="/gallery">Gallery</a><a href="/login">Login</a><a href="/privacy">Privacy</a></div>
            <div><h3>Visit</h3><a href="/reservation">Reserve a table</a><a data-setting-href="whatsapp" data-href-prefix="https://wa.me/" href="#">WhatsApp</a><a data-setting-href="phone" data-href-prefix="tel:" href="#">Call us</a></div>
            <div><h3>Hours</h3><span data-setting="opening_hours"></span><span data-setting="address"></span></div>
          </div>
          <div class="footer-bottom">© ${new Date().getFullYear()} Jaini Food. Crafted for fresh food and good conversations.</div>
        </div>
      </footer>
    `;
  }

  function setupReveal() {
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add("visible");
          observer.unobserve(entry.target);
        }
      });
    }, { threshold:.12 });
    qsa(".reveal").forEach(element => observer.observe(element));
  }

  function setupScrollHeader() {
    window.addEventListener("scroll", () => {
      qs("#siteHeader")?.classList.toggle("scrolled", window.scrollY > 30);
    }, { passive:true });
  }

  function setupParallax() {
    const image = qs(".hero-image-stage img");
    if (!image || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let lastOffset = 0;
    window.addEventListener("scroll", () => {
      const offset = Math.min(34, window.scrollY * .055);
      if (Math.abs(offset - lastOffset) < 1) return;
      lastOffset = offset;
      image.animate(
        [{ transform:`translateY(${offset}px)` }],
        { duration:260, easing:"ease-out", fill:"forwards" }
      );
    }, { passive:true });
  }

  async function initCommon() {
    renderHeader();
    renderFooter();
    setupReveal();
    setupScrollHeader();
    setupParallax();
    await Promise.all([loadSettings(), loadUser()]);
    renderCartCount();
  }

  return {
    state, qs, qsa, api, escapeHtml, money, showToast, loadSettings, loadDishes,
    loadUser, addToCart, updateCart, removeFromCart, clearCart, cartCount,
    cartTotal, renderCartCount, initCommon
  };
})();

document.addEventListener("click", event => {
  const toggle = event.target.closest("[data-password-toggle]");
  if (!toggle) return;
  const input = document.getElementById(toggle.dataset.passwordToggle);
  if (!input) return;
  const showing = input.type === "password";
  input.type = showing ? "text" : "password";
  toggle.textContent = showing ? "Hide" : "Show";
  toggle.setAttribute("aria-pressed", String(showing));
});

window.BrewAndBite = BrewAndBite;
document.addEventListener("DOMContentLoaded", BrewAndBite.initCommon);
