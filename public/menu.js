"use strict";

document.addEventListener("DOMContentLoaded", async () => {
  const { loadDishes, state, escapeHtml, money, addToCart, api, showToast, qs, qsa } = window.BrewAndBite;
  let category = "All";
  let query = "";

  function renderCategories() {
    const categories = ["All", ...new Set(state.dishes.map(dish => dish.category))];
    qs("#categoryFilters").innerHTML = categories.map(value =>
      `<button type="button" class="${category === value ? "active" : ""}" data-category="${escapeHtml(value)}">${escapeHtml(value)}</button>`
    ).join("");
  }

  function renderMenu() {
    const filtered = state.dishes.filter(dish =>
      (category === "All" || dish.category === category) &&
      `${dish.name} ${dish.description} ${dish.category}`.toLowerCase().includes(query)
    );
    qs("#menuGrid").innerHTML = filtered.map(dish => `
      <article class="menu-item reveal">
        <img src="${escapeHtml(dish.image_url)}" alt="${escapeHtml(dish.name)}" width="240" height="240" loading="lazy">
        <div><h3>${escapeHtml(dish.name)}</h3><p>${escapeHtml(dish.description)}</p>
          <div class="menu-item-meta"><strong>${money(dish.price)}</strong><span>${Number(dish.average_rating || 0).toFixed(1)} ★ · ${dish.review_count || 0}</span><button type="button" data-add="${dish.id}" aria-label="Add ${escapeHtml(dish.name)}">+</button></div>
          <button type="button" class="text-link dish-review-link" data-dish="${dish.id}">View & review</button>
        </div>
      </article>
    `).join("");
    qs("#emptyMenu").hidden = filtered.length > 0;
    const observer = new IntersectionObserver(entries => entries.forEach(entry => {
      if (entry.isIntersecting) entry.target.classList.add("visible");
    }), { threshold:.08 });
    qsa(".menu-item.reveal").forEach(element => observer.observe(element));
  }

  async function openDish(id) {
    const dish = state.dishes.find(item => item.id === id);
    if (!dish) return;
    let reviews = [];
    try { reviews = (await api(`/api/dishes/${id}/reviews`)).reviews; } catch {}
    qs("#dishDetail").innerHTML = `
      <img class="dish-modal-image" src="${escapeHtml(dish.image_url)}" alt="${escapeHtml(dish.name)}">
      <p class="eyebrow">${escapeHtml(dish.category)}</p><h2>${escapeHtml(dish.name)}</h2><p>${escapeHtml(dish.description)}</p>
      <p><strong>${money(dish.price)}</strong> · ${Number(dish.average_rating || 0).toFixed(1)} ★</p>
      <div>${reviews.length ? reviews.map(review => `<p><b>${"★".repeat(review.rating)}</b> ${escapeHtml(review.comment)}<br><small>${escapeHtml(review.name)}</small></p>`).join("") : "<p>No reviews yet.</p>"}</div>
      <form id="reviewForm" class="review-form">
        <label class="field">Rating<select name="rating"><option value="5">★★★★★</option><option value="4">★★★★</option><option value="3">★★★</option><option value="2">★★</option><option value="1">★</option></select></label>
        <label class="field">Review<textarea name="comment" maxlength="500" required></textarea></label>
        <p class="form-error" id="reviewError"></p><button class="button button-dark" type="submit">Submit review</button>
      </form>
    `;
    qs("#dishModal").classList.add("open");
    qs("#dishModal").setAttribute("aria-hidden", "false");
    qs("#reviewForm").addEventListener("submit", async event => {
      event.preventDefault();
      if (!state.user) {
        location.href = "/account";
        return;
      }
      const data = new FormData(event.currentTarget);
      try {
        await api(`/api/dishes/${id}/reviews`, { method:"POST", body:JSON.stringify({ rating:Number(data.get("rating")), comment:data.get("comment") }) });
        qs("#dishModal").classList.remove("open");
        await loadDishes();
        renderMenu();
        showToast("Review submitted");
      } catch (error) {
        qs("#reviewError").textContent = error.message;
      }
    });
  }

  try {
    await loadDishes();
    renderCategories();
    renderMenu();
  } catch (error) {
    showToast(error.message);
  }

  qs("#categoryFilters").addEventListener("click", event => {
    const button = event.target.closest("[data-category]");
    if (!button) return;
    category = button.dataset.category;
    renderCategories();
    renderMenu();
  });
  qs("#menuSearch").addEventListener("input", event => {
    query = event.target.value.trim().toLowerCase();
    renderMenu();
  });
  qs("#menuGrid").addEventListener("click", event => {
    const add = event.target.closest("[data-add]");
    const detail = event.target.closest("[data-dish]");
    if (add) addToCart(Number(add.dataset.add));
    if (detail) openDish(Number(detail.dataset.dish));
  });
  qs("[data-close-lightbox]").addEventListener("click", () => {
    qs("#dishModal").classList.remove("open");
    qs("#dishModal").setAttribute("aria-hidden", "true");
  });
});
