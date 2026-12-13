"use strict";

document.addEventListener("DOMContentLoaded", async () => {
  const { loadDishes, state, updateCart, removeFromCart, cartTotal, money, escapeHtml, qs } = window.BrewAndBite;
  await loadDishes();

  function render() {
    const isEmpty = state.cart.length === 0;
    qs("#emptyCart").hidden = !isEmpty;
    qs("#cartSummary").hidden = isEmpty;
    qs("#cartList").innerHTML = state.cart.map(entry => {
      const dish = state.dishes.find(item => item.id === entry.id);
      if (!dish) return "";
      return `<article class="cart-item">
        <img src="${escapeHtml(dish.image_url)}" alt="${escapeHtml(dish.name)}" width="220" height="220">
        <div><h3>${escapeHtml(dish.name)}</h3><p>${money(dish.price)} each</p><div class="quantity"><button type="button" data-qty="-1" data-id="${dish.id}" aria-label="Decrease">−</button><b>${entry.qty}</b><button type="button" data-qty="1" data-id="${dish.id}" aria-label="Increase">+</button></div></div>
        <button class="remove" type="button" data-remove="${dish.id}" aria-label="Remove">×</button>
      </article>`;
    }).join("");
    qs("#cartSubtotal").textContent = money(cartTotal());
    qs("#cartTotal").textContent = money(cartTotal());
  }

  qs("#cartList").addEventListener("click", event => {
    const qty = event.target.closest("[data-qty]");
    const remove = event.target.closest("[data-remove]");
    if (qty) updateCart(Number(qty.dataset.id), Number(qty.dataset.qty));
    if (remove) removeFromCart(Number(remove.dataset.remove));
    render();
  });
  render();
});
