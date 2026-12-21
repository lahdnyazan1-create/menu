// ============================================================
//  قالب Luxury (معرف: luxury)
//  للمطاعم الراقية
//  التخطيط: compact / vertical / list / image-side / floating
//  (هيدر رسمي قصير + أقسام عمودية + قائمة منتجات أنيقة بصور جانبية + سلة عائمة)
// ============================================================
export const luxuryTemplate = {
    templateId: 'luxury',
    templateVersion: 1,
    theme: {
        primary: '#D4A961',
        secondary: '#B38F4F',
        background: '#1A1A1A',
        surface: '#1C1C1C',
        text: '#F5F1E8',
        muted: '#B0A99B',
        backgroundSoft: '#1A1A1A'
    },
    typography: {
        fontFamily: 'Cairo, sans-serif',
        headingWeight: 900,
        bodyWeight: 400
    },
    layout: {
        headerStyle: 'compact',
        categoriesStyle: 'vertical',
        productsStyle: 'list',
        productCardStyle: 'image-side',
        cartStyle: 'floating',
        header: { height: 190, top: 0 },
        categories: { stickyTop: 62 },
        products: { maxWidth: 460 },
        productCard: { radius: 16, shadow: '0 4px 16px rgba(212,169,97,0.15)' },
        cart: { bottom: 16, radius: 16 }
    },
    visibility: {
        showOffers: true,
        showSocialLinks: true,
        showRestaurantInfo: true
    },
    // CSS خاص بالقالب يُحقن في <style id="template-style"> عند التحميل
    style: `
        body.template-luxury .header-overlay {
            background: linear-gradient(to bottom, rgba(20,20,20,.88) 0%, rgba(20,20,20,.6) 60%, var(--bg-soft) 100%);
        }
        body.template-luxury header { border-bottom: 1px solid rgba(212,169,97,.35); }
        body.template-luxury .category-title {
            letter-spacing: .5px;
            border-bottom: 1px solid rgba(212,169,97,.25);
            padding-bottom: 8px;
        }
        body.template-luxury .category-title::before { background: #D4A961; width: 3px; }
        body.template-luxury .product-card { background: transparent; }
        body.template-luxury .price-tag { color: #D4A961; letter-spacing: .3px; }
        body.template-luxury .tab { color: #B0A99B; }
        body.template-luxury .tab:not(.active) {
            background: transparent !important;
            box-shadow: none;
            border: 1px solid rgba(212,169,97,.2);
        }
        body.template-luxury .tab.active { color: #1A1A1A; }
        body.template-luxury .cart-bar { background: #D4A961; color: #1A1A1A; }
        body.template-luxury .cart-bar .cart-count { background: #1A1A1A; color: #D4A961; }
        body.template-luxury .btn-main { background: #D4A961; color: #1A1A1A; }
    `
};

export default luxuryTemplate;
