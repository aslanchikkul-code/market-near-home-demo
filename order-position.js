const floatingOrder = document.getElementById('order-card');
const orderGrip = document.getElementById('order-grip');
const orderHome = document.getElementById('order-home');
let orderPosition;
let orderDrag;

function resetOrderPosition() {
  orderPosition = undefined;
  floatingOrder.classList.remove('is-moved');
  orderHome.hidden = true;
}

function keepOrderOnScreen() {
  if (!orderPosition || floatingOrder.hidden) return;
  const viewport = document.documentElement;
  const margin = 6;
  const maxLeft = Math.max(margin, viewport.clientWidth - floatingOrder.offsetWidth - margin);
  const maxTop = Math.max(margin, viewport.clientHeight - floatingOrder.offsetHeight - margin);
  orderPosition.x = Math.min(maxLeft, Math.max(margin, orderPosition.x));
  orderPosition.y = Math.min(maxTop, Math.max(margin, orderPosition.y));
  floatingOrder.style.setProperty('--order-left', orderPosition.x + 'px');
  floatingOrder.style.setProperty('--order-top', orderPosition.y + 'px');
  floatingOrder.classList.add('is-moved');
  orderHome.hidden = false;
}

function moveOrder(x, y) {
  orderPosition = {x, y};
  keepOrderOnScreen();
}

orderGrip.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0) return;
  const rect = floatingOrder.getBoundingClientRect();
  orderDrag = {
    id: event.pointerId, startX: event.clientX, startY: event.clientY,
    left: rect.left, top: rect.top
  };
  orderGrip.setPointerCapture(event.pointerId);
});

orderGrip.addEventListener('pointermove', event => {
  if (orderDrag?.id !== event.pointerId) return;
  const dx = event.clientX - orderDrag.startX;
  const dy = event.clientY - orderDrag.startY;
  if (!floatingOrder.classList.contains('is-moving') && Math.hypot(dx, dy) < 4) return;
  floatingOrder.classList.add('is-moving');
  moveOrder(orderDrag.left + dx, orderDrag.top + dy);
});

orderGrip.addEventListener('lostpointercapture', event => {
  if (orderDrag?.id !== event.pointerId) return;
  orderDrag = undefined;
  floatingOrder.classList.remove('is-moving');
});

orderGrip.addEventListener('keydown', event => {
  if (event.key === 'Home') {
    event.preventDefault();
    resetOrderPosition();
    return;
  }
  const directions = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};
  if (!Object.hasOwn(directions, event.key)) return;
  event.preventDefault();
  const [dx, dy] = directions[event.key];
  const distance = event.shiftKey ? 40 : 12;
  const rect = floatingOrder.getBoundingClientRect();
  moveOrder(rect.left + dx * distance, rect.top + dy * distance);
});

orderHome.addEventListener('click', () => {
  resetOrderPosition();
  orderGrip.focus({preventScroll: true});
});
window.addEventListener('resize', keepOrderOnScreen);
new ResizeObserver(keepOrderOnScreen).observe(floatingOrder);
