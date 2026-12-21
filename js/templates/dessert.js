// ============================================================
//  قالب Dessert (معرف: dessert)
//  للحلويات والتشيز كيك
//  التخطيط: hero / segmented / grid / image-full / bottom-bar
//  (هيدر كبير بصورة + شرائح أقسام + بطاقات بصور ممتدة وحواف منحنية)
// ============================================================
export const dessertTemplate = {
    templateId: 'dessert',
    templateVersion: 1,
    theme: {
        primary: '#E8A0BF',
        secondary: '#C9A227',
        background: '#FFF9F6',
        surface: '#FFFFFF',
        text: '#3B2F2F',
        muted: '#8A7B73',
        backgroundSoft: '#FFF9F6'
    },
    typography: {
        fontFamily: 'Cairo, sans-serif',
        headingWeight: 900,
        bodyWeight: 400
    },
    layout: {
        headerStyle: 'hero',
        categoriesStyle: 'segmented',
        productsStyle: 'grid',
        productCardStyle: 'image-full',
        cartStyle: 'bottom-bar',
        header: { height: 440, top: 0 },
        categories: { stickyTop: 62 },
        products: { maxWidth: 620 },
        productCard: { radius: 28, shadow: '0 10px 30px rgba(232,160,191,0.18)' },
        cart: { bottom: 20, radius: 28 }
    },
    visibility: {
        showOffers: true,
        showSocialLinks: true,
        showRestaurantInfo: true
    },
    // CSS خاص بالقالب يُحقن في <style id="template-style"> عند التحميل
    style: `
        body.template-dessert .header-overlay {
            background: linear-gradient(to bottom, rgba(255,249,246,.45) 0%, rgba(232,160,191,.22) 55%, var(--bg-soft) 100%);
        }
        body.template-dessert .category-title::before { background: #E8A0BF; }
        body.template-dessert .product-card { border: 1px solid rgba(232,160,191,.28); }
        body.template-dessert .price-tag { color: #C9A227; }
        body.template-dessert .tab.active::before { background: #E8A0BF; }
    `
};

export default dessertTemplate;
