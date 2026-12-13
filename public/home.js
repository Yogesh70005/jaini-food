"use strict";

document.addEventListener("DOMContentLoaded", async () => {
  const { loadDishes, state, escapeHtml, money } = window.BrewAndBite;
  try {
    await loadDishes();
    const grid = document.querySelector("#featuredGrid");
    grid.innerHTML = state.dishes.slice(0,3).map(dish => `
      <article class="feature-card reveal">
        <img src="${escapeHtml(dish.image_url)}" alt="${escapeHtml(dish.name)}" width="700" height="900" loading="lazy">
        <div class="feature-card-overlay"><h3>${escapeHtml(dish.name)}</h3><p>${escapeHtml(dish.description)}</p><strong>${money(dish.price)}</strong></div>
      </article>
    `).join("");
    const observer = new IntersectionObserver(entries => entries.forEach(entry => {
      if (entry.isIntersecting) entry.target.classList.add("visible");
    }), { threshold:.12 });
    grid.querySelectorAll(".reveal").forEach(element => observer.observe(element));
  } catch (error) {
    document.querySelector("#featuredGrid").textContent = error.message;
  }
});
