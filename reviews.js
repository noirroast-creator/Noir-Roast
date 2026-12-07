// NOIR ROAST: product star ratings + Supabase-backed reviews modal.
(() => {
  const triggers = [...document.querySelectorAll('[data-reviews-trigger]')];
  if (!triggers.length) return;

  const STAR_PATH = 'M12 2.4l2.86 5.8 6.4.93-4.63 4.51 1.09 6.38L12 17l-5.72 3.02 1.09-6.38L2.74 9.13l6.4-.93L12 2.4z';
  let gradSeq = 0;

  const createStarSvg = (mode) => {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'review-star');
    svg.setAttribute('aria-hidden', 'true');

    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', STAR_PATH);
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.7');
    path.setAttribute('stroke-linejoin', 'round');

    if (mode === 'full') {
      path.setAttribute('fill', 'currentColor');
    } else if (mode === 'half') {
      gradSeq += 1;
      const gradId = `noir-star-half-${gradSeq}`;
      const defs = document.createElementNS(ns, 'defs');
      const grad = document.createElementNS(ns, 'linearGradient');
      grad.setAttribute('id', gradId);
      const s1 = document.createElementNS(ns, 'stop');
      s1.setAttribute('offset', '50%');
      s1.setAttribute('stop-color', 'currentColor');
      const s2 = document.createElementNS(ns, 'stop');
      s2.setAttribute('offset', '50%');
      s2.setAttribute('stop-color', 'transparent');
      grad.append(s1, s2);
      defs.append(grad);
      svg.append(defs);
      path.setAttribute('fill', `url(#${gradId})`);
    } else {
      path.setAttribute('fill', 'none');
    }

    svg.append(path);
    return svg;
  };

  const renderStars = (container, rating) => {
    const rounded = Math.round(Number(rating || 0) * 2) / 2;
    const nodes = [];
    for (let i = 1; i <= 5; i += 1) {
      if (rounded >= i) nodes.push(createStarSvg('full'));
      else if (rounded >= i - 0.5) nodes.push(createStarSvg('half'));
      else nodes.push(createStarSvg('empty'));
    }
    container.replaceChildren(...nodes);
  };

  const countLabel = (count) => {
    const n = Number(count || 0);
    if (n <= 0) return 'Be the first to review';
    return `${n} review${n === 1 ? '' : 's'}`;
  };

  const applySummary = (productId, avgRating, reviewCount) => {
    triggers
      .filter((btn) => btn.dataset.reviewsTrigger === productId)
      .forEach((btn) => {
        const starsEl = btn.querySelector('.review-stars');
        const countEl = btn.querySelector('[data-review-count]');
        if (starsEl) renderStars(starsEl, avgRating);
        if (countEl) countEl.textContent = countLabel(reviewCount);
        const name = btn.dataset.productName || 'this product';
        const n = Number(reviewCount || 0);
        btn.setAttribute(
          'aria-label',
          n > 0
            ? `${Number(avgRating).toFixed(1)} out of 5 stars from ${n} review${n === 1 ? '' : 's'} for ${name}. Open reviews.`
            : `No reviews yet for ${name}. Be the first to review.`,
        );
      });
  };

  // Paint initial 0-star state immediately, then hydrate from Supabase.
  triggers.forEach((btn) => applySummary(btn.dataset.reviewsTrigger, 0, 0));

  const PRODUCT_NAMES = { original: 'The Original', duo: 'The Duo' };

  const loadSummaries = async () => {
    if (!window.NoirData || !window.NoirData.available) return;
    try {
      const rows = await window.NoirData.getReviewSummaries();
      if (Array.isArray(rows)) {
        rows.forEach((row) => applySummary(row.product_id, row.avg_rating, row.review_count));
      }
    } catch {
      /* Database migration may not be run yet; keep graceful default state. */
    }
  };

  /* ---------- Reviews Modal ---------- */
  let modalRoot = null;
  let activeProduct = null; // { id, name }
  let selectedRating = 5;
  let lastFocus = null;
  let busy = false;

  const buildModal = () => {
    const wrap = document.createElement('div');
    wrap.className = 'reviews-overlay';
    wrap.hidden = true;
    wrap.innerHTML = `
      <div class="reviews-modal" role="dialog" aria-modal="true" aria-labelledby="reviews-modal-title">
        <button class="auth-close" type="button" data-reviews-close aria-label="Close reviews">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg>
        </button>
        <div class="reviews-head">
          <p class="reviews-eyebrow">Customer reviews</p>
          <h2 id="reviews-modal-title" class="reviews-title" tabindex="-1" data-reviews-title></h2>
          <div class="reviews-summary">
            <span class="review-stars" data-modal-stars aria-hidden="true"></span>
            <span data-modal-summary></span>
          </div>
        </div>

        <p class="reviews-status" data-reviews-status>Loading reviews&hellip;</p>
        <ul class="reviews-list" data-reviews-list hidden></ul>

        <div class="reviews-form-wrap">
          <h3 class="reviews-form-title" data-form-title>Write a review</h3>
          <form class="reviews-form" data-reviews-form novalidate>
            <div class="field" data-product-field hidden>
              <label for="review-product">Product</label>
              <select id="review-product" name="product">
                <option value="original">The Original</option>
                <option value="duo">The Duo</option>
              </select>
            </div>
            <div class="field">
              <label id="review-rating-label">Your rating</label>
              <div class="star-picker" role="radiogroup" aria-labelledby="review-rating-label" data-star-picker></div>
            </div>
            <div class="field">
              <label for="review-name">Your name</label>
              <input id="review-name" name="name" type="text" maxlength="60" placeholder="e.g. Aarav S." required>
            </div>
            <div class="field">
              <label for="review-comment">Your review</label>
              <textarea id="review-comment" name="comment" maxlength="800" placeholder="Share what you liked about the roast and chocolate..." required></textarea>
            </div>
            <button class="btn btn-dark reviews-submit" type="submit" data-reviews-submit>Submit review</button>
            <p class="reviews-msg" data-reviews-msg role="status" hidden></p>
          </form>
        </div>
      </div>`;
    document.body.append(wrap);
    return wrap;
  };

  const q = (selector) => modalRoot.querySelector(selector);

  const setMsg = (text, isError = false) => {
    const el = q('[data-reviews-msg]');
    el.textContent = text || '';
    el.classList.toggle('is-error', isError);
    el.hidden = !text;
  };

  const renderPicker = (rating) => {
    selectedRating = rating;
    const picker = q('[data-star-picker]');
    const buttons = [];
    for (let i = 1; i <= 5; i += 1) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'star-pick';
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', String(i === rating));
      btn.setAttribute('aria-label', `${i} star${i === 1 ? '' : 's'}`);
      btn.append(createStarSvg(i <= rating ? 'full' : 'empty'));
      btn.addEventListener('click', () => renderPicker(i));
      buttons.push(btn);
    }
    picker.replaceChildren(...buttons);
  };

  const formatDate = (iso) => {
    try {
      return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso));
    } catch { return ''; }
  };

  const renderModalData = (data) => {
    const count = Number(data.review_count || 0);
    const avg = Number(data.avg_rating || 0);
    renderStars(q('[data-modal-stars]'), avg);
    q('[data-modal-summary]').innerHTML = count > 0
      ? `<strong>${avg.toFixed(1)}</strong> out of 5 &middot; ${countLabel(count)}`
      : 'No reviews yet';

    applySummary(data.product_id, avg, count);

    const list = q('[data-reviews-list]');
    const statusEl = q('[data-reviews-status]');
    const reviews = Array.isArray(data.reviews) ? data.reviews : [];

    if (!reviews.length) {
      list.hidden = true;
      list.replaceChildren();
      statusEl.textContent = 'No reviews yet. Be the first to share your thoughts below.';
      statusEl.hidden = false;
    } else {
      statusEl.hidden = true;
      list.hidden = false;
      list.replaceChildren(...reviews.map((rev) => {
        const li = document.createElement('li');
        li.className = 'review-card';

        const top = document.createElement('div');
        top.className = 'review-card-top';
        const author = document.createElement('span');
        author.className = 'review-author';
        author.textContent = rev.reviewer_name;
        if (rev.product_name) {
          const prod = document.createElement('span');
          prod.className = 'review-badge';
          prod.textContent = rev.product_name;
          author.append(prod);
        }
        if (rev.is_mine) {
          const badge = document.createElement('span');
          badge.className = 'review-badge';
          badge.textContent = 'Your review';
          author.append(badge);
        }
        const date = document.createElement('span');
        date.className = 'review-date';
        date.textContent = formatDate(rev.created_at);
        top.append(author, date);

        const stars = document.createElement('div');
        stars.className = 'review-stars';
        stars.setAttribute('aria-label', `${rev.rating} out of 5 stars`);
        renderStars(stars, rev.rating);

        const comment = document.createElement('p');
        comment.className = 'review-comment';
        comment.textContent = rev.comment;

        li.append(top, stars, comment);
        return li;
      }));
    }

    if (data.my_review) {
      q('[data-form-title]').textContent = 'Update your review';
      q('[data-reviews-submit]').textContent = 'Update review';
      q('#review-name').value = data.my_review.reviewer_name || '';
      q('#review-comment').value = data.my_review.comment || '';
      renderPicker(Number(data.my_review.rating) || 5);
    } else {
      q('[data-form-title]').textContent = 'Write a review';
      q('[data-reviews-submit]').textContent = 'Submit review';
    }
  };

  const closeModal = () => {
    if (!modalRoot || modalRoot.hidden) return;
    modalRoot.hidden = true;
    document.body.classList.remove('reviews-open');
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
    activeProduct = null;
  };

  const wireModal = () => {
    modalRoot.addEventListener('click', (event) => {
      if (event.target === modalRoot || event.target.closest('[data-reviews-close]')) closeModal();
    });

    document.addEventListener('keydown', (event) => {
      if (!modalRoot || modalRoot.hidden) return;
      if (event.key === 'Escape') closeModal();
    });

    q('[data-reviews-form]').addEventListener('submit', async (event) => {
      event.preventDefault();
      if (busy || !activeProduct) return;
      setMsg('');

      const nameInput = q('#review-name');
      const commentInput = q('#review-comment');
      const name = nameInput.value.trim();
      const comment = commentInput.value.trim();

      if (name.length < 2) { setMsg('Please enter your name (at least 2 characters).', true); nameInput.focus(); return; }
      if (comment.length < 5) { setMsg('Please write a short review (at least 5 characters).', true); commentInput.focus(); return; }
      if (!window.NoirData || !window.NoirData.available) {
        setMsg('Reviews are unavailable right now. Please try again shortly.', true);
        return;
      }

      busy = true;
      const submitBtn = q('[data-reviews-submit]');
      submitBtn.disabled = true;

      try {
        let user = await window.NoirData.getUser();
        if (!user && window.NoirAuthUI) {
          user = await window.NoirAuthUI.open();
        }
        if (!user) {
          setMsg('Please sign in to submit your review.', true);
          return;
        }

        const targetId = activeProduct.id === 'all' ? q('#review-product').value : activeProduct.id;
        await window.NoirData.submitProductReview({
          productId: targetId,
          rating: selectedRating,
          name,
          comment,
        });
        if (activeProduct.id === 'all') {
          await loadSummaries();
          const allData = await loadAllProductReviews();
          renderModalData(allData);
          renderSectionData(allData);
        } else {
          const updated = await window.NoirData.getProductReviews(targetId);
          renderModalData(updated);
          await loadSummaries();
          await loadSection();
        }
        setMsg('Thank you! Your review has been saved.');
      } catch {
        setMsg('We could not save your review right now. Please try again.', true);
      } finally {
        busy = false;
        submitBtn.disabled = false;
      }
    });
  };

  const loadAllProductReviews = async () => {
    const [orig, duo] = await Promise.all([
      window.NoirData.getProductReviews('original'),
      window.NoirData.getProductReviews('duo'),
    ]);
    const list = [
      ...(orig.reviews || []).map((r) => ({ ...r, product_id: 'original', product_name: PRODUCT_NAMES.original })),
      ...(duo.reviews || []).map((r) => ({ ...r, product_id: 'duo', product_name: PRODUCT_NAMES.duo })),
    ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    const count = Number(orig.review_count || 0) + Number(duo.review_count || 0);
    const weighted = Number(orig.avg_rating || 0) * Number(orig.review_count || 0)
      + Number(duo.avg_rating || 0) * Number(duo.review_count || 0);
    return {
      product_id: 'all',
      review_count: count,
      avg_rating: count > 0 ? weighted / count : 0,
      reviews: list,
      my_review: null,
    };
  };

  const openModal = async (productId, productName) => {
    if (!modalRoot) {
      modalRoot = buildModal();
      wireModal();
    }
    activeProduct = { id: productId, name: productName };
    lastFocus = document.activeElement;

    q('[data-reviews-title]').textContent = productName;
    q('[data-product-field]').hidden = productId !== 'all';
    q('[data-reviews-list]').hidden = true;
    q('[data-reviews-status]').textContent = 'Loading reviews\u2026';
    q('[data-reviews-status]').hidden = false;
    q('#review-name').value = '';
    q('#review-comment').value = '';
    renderPicker(5);
    setMsg('');

    modalRoot.hidden = false;
    document.body.classList.add('reviews-open');
    q('[data-reviews-title]').focus({ preventScroll: true });

    if (!window.NoirData || !window.NoirData.available) {
      renderModalData({ product_id: productId, review_count: 0, avg_rating: 0, reviews: [], my_review: null });
      return;
    }

    try {
      const data = productId === 'all'
        ? await loadAllProductReviews()
        : await window.NoirData.getProductReviews(productId);
      if (activeProduct && activeProduct.id === productId) renderModalData(data);
    } catch {
      if (activeProduct && activeProduct.id === productId) {
        renderModalData({ product_id: productId, review_count: 0, avg_rating: 0, reviews: [], my_review: null });
      }
    }
  };

  triggers.forEach((btn) => {
    btn.addEventListener('click', () => {
      openModal(btn.dataset.reviewsTrigger, btn.dataset.productName || 'Product');
    });
  });

  /* ---------- Bottom Customer Reviews Carousel Section ---------- */
  const crSection = document.querySelector('.customer-reviews');
  let crState = { reviews: [], filter: 'all', sort: 'newest' };

  const updateCarouselNav = () => {
    if (!crSection) return;
    const viewport = crSection.querySelector('.cr-viewport');
    const prev = crSection.querySelector('[data-cr-prev]');
    const next = crSection.querySelector('[data-cr-next]');
    if (!viewport || !prev || !next) return;
    prev.disabled = viewport.scrollLeft <= 2;
    next.disabled = viewport.scrollLeft + viewport.clientWidth >= viewport.scrollWidth - 2;
  };

  const renderSectionCards = () => {
    if (!crSection) return;
    const track = crSection.querySelector('[data-cr-track]');
    const empty = crSection.querySelector('[data-cr-empty]');
    const nav = crSection.querySelector('[data-cr-nav]');
    const filterLabel = crSection.querySelector('[data-cr-filter-label]');
    const filterBtn = crSection.querySelector('[data-cr-filter]');
    const sortBtn = crSection.querySelector('[data-cr-sort]');

    let list = crState.reviews.slice();
    if (crState.filter !== 'all') {
      list = list.filter((r) => r.product_id === crState.filter);
    }
    if (crState.sort === 'highest') list.sort((a, b) => b.rating - a.rating);
    else if (crState.sort === 'lowest') list.sort((a, b) => a.rating - b.rating);
    else list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    const labelParts = [];
    if (crState.filter !== 'all') labelParts.push(`Filtered: ${PRODUCT_NAMES[crState.filter]}`);
    if (crState.sort === 'highest') labelParts.push('Sorted: Highest rated');
    else if (crState.sort === 'lowest') labelParts.push('Sorted: Lowest rated');
    filterLabel.textContent = labelParts.join(' · ');
    filterLabel.hidden = labelParts.length === 0;
    filterBtn.classList.toggle('is-active', crState.filter !== 'all');
    sortBtn.classList.toggle('is-active', crState.sort !== 'newest');

    if (!list.length) {
      track.replaceChildren();
      empty.hidden = false;
      nav.hidden = true;
      return;
    }

    empty.hidden = true;
    nav.hidden = false;
    track.replaceChildren(...list.map((rev) => {
      const card = document.createElement('article');
      card.className = 'cr-card';

      const stars = document.createElement('div');
      stars.className = 'review-stars';
      stars.setAttribute('aria-label', `${rev.rating} out of 5 stars`);
      renderStars(stars, rev.rating);

      const author = document.createElement('p');
      author.className = 'cr-card-author';
      author.textContent = rev.reviewer_name;

      const product = document.createElement('p');
      product.className = 'cr-card-product';
      product.textContent = rev.product_name || PRODUCT_NAMES[rev.product_id] || 'NOIR ROAST';

      const comment = document.createElement('p');
      comment.className = 'cr-card-comment';
      comment.textContent = rev.comment;

      card.append(stars, author, product, comment);
      return card;
    }));

    const viewport = crSection.querySelector('.cr-viewport');
    if (viewport) viewport.scrollLeft = 0;
    window.requestAnimationFrame(updateCarouselNav);
  };

  const renderSectionData = (data) => {
    if (!crSection) return;
    const count = Number(data.review_count || 0);
    const avg = Number(data.avg_rating || 0);
    crSection.querySelector('[data-cr-avg]').textContent = count > 0 ? avg.toFixed(1) : '0.0';
    crSection.querySelector('[data-cr-count]').textContent = count > 0 ? `${count} review${count === 1 ? '' : 's'}` : 'No reviews yet';
    crState.reviews = Array.isArray(data.reviews) ? data.reviews : [];
    renderSectionCards();
  };

  const loadSection = async () => {
    if (!crSection) return;
    if (!window.NoirData || !window.NoirData.available) {
      renderSectionData({ review_count: 0, avg_rating: 0, reviews: [] });
      return;
    }
    try {
      const data = await loadAllProductReviews();
      renderSectionData(data);
    } catch {
      renderSectionData({ review_count: 0, avg_rating: 0, reviews: [] });
    }
  };

  if (crSection) {
    const viewport = crSection.querySelector('.cr-viewport');
    const stepScroll = (dir) => {
      const firstCard = crSection.querySelector('.cr-card');
      const step = firstCard ? firstCard.getBoundingClientRect().width + 16 : viewport.clientWidth;
      viewport.scrollBy({ left: dir * step, behavior: 'smooth' });
    };

    crSection.querySelector('[data-cr-write]').addEventListener('click', () => openModal('all', 'NOIR ROAST'));
    crSection.querySelector('[data-cr-prev]').addEventListener('click', () => stepScroll(-1));
    crSection.querySelector('[data-cr-next]').addEventListener('click', () => stepScroll(1));
    viewport.addEventListener('scroll', updateCarouselNav, { passive: true });
    window.addEventListener('resize', updateCarouselNav);

    const FILTERS = ['all', 'original', 'duo'];
    crSection.querySelector('[data-cr-filter]').addEventListener('click', () => {
      const idx = FILTERS.indexOf(crState.filter);
      crState.filter = FILTERS[(idx + 1) % FILTERS.length];
      renderSectionCards();
    });

    const SORTS = ['newest', 'highest', 'lowest'];
    crSection.querySelector('[data-cr-sort]').addEventListener('click', () => {
      const idx = SORTS.indexOf(crState.sort);
      crState.sort = SORTS[(idx + 1) % SORTS.length];
      renderSectionCards();
    });
  }

  loadSummaries();
  loadSection();
})();
