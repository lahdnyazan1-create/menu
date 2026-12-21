// ============================================================
//  قالب Coffee House (معرف: coffee-house)
//  للكافيهات والمقاهي
//  التخطيط: cover / horizontal / grid / image-top / bottom-bar
//  (هوية دافئة + غلاف بني مريح + بطاقات بشبكة وشريط سلة سفلي)
// ============================================================
export const coffeeHouseTemplate = {
    templateId: 'coffee-house',
    templateVersion: 1,
    theme: {
        primary: '#6F4E37',
        secondary: '#C8A27A',
        background: '#FAF7F2',
        surface: '#FFFFFF',
        text: '#25211E',
        muted: '#77716A',
        backgroundSoft: '#FAF7F2'
    },
    typography: {
        fontFamily: 'Cairo, sans-serif',
        headingWeight: 900,
        bodyWeight: 400
    },
    layout: {
        headerStyle: 'cover',
        categoriesStyle: 'horizontal',
        productsStyle: 'grid',
        productCardStyle: 'image-top',
        cartStyle: 'bottom-bar',
        header: { height: 380, top: 0 },
        categories: { stickyTop: 62 },
        products: { maxWidth: 600 },
        productCard: { radius: 24, shadow: '0 8px 24px rgba(111,78,55,0.12)' },
        cart: { bottom: 20, radius: 24 }
    },
    visibility: {
        showOffers: true,
        showSocialLinks: true,
        showRestaurantInfo: true
    },
    // CSS خاص بالقالب يُحقن في <style id="template-style"> عند التحميل
    style: `
        body.template-coffee-house .header-overlay {
            background: linear-gradient(to bottom, rgba(111,78,55,.55) 0%, rgba(111,78,55,.28) 55%, var(--bg-soft) 100%);
        }
        body.template-coffee-house header p {
            background: rgba(255,255,255,.78);
            color: #6F4E37;
        }
        body.template-coffee-house .category-title::before { background: #6F4E37; }
        body.template-coffee-house .product-card { border: 1px solid rgba(111,78,55,.10); }
        body.template-coffee-house .price-tag { color: #6F4E37; }
        body.template-coffee-house .tab.active::before { background: #6F4E37; }
    `
};

export default coffeeHouseTemplate;
