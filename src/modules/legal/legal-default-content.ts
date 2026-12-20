/**
 * Verified default legal documents (AR/EN) for SOUQNAA Customer & Seller apps.
 * Reflects ACTUAL backend integrations & business rules verified in the codebase:
 * - Default refund window: 14 days from delivery (configurable via RefundPolicy)
 * - Default currency: YER (configurable via SystemSetting/marketplace config)
 * - Payment channels: Cash on Delivery, SOUQNAAPAY Wallet, Kuraimi, CashPay, OneCash, Jawali, Jaib, Yemen Wallet
 * - Delivery model: Hybrid (Standard Parcel, Heavy Local, Heavy Inter-Governorate, Oversized Special, Manual Quote)
 * - SMS OTP providers: Alawael / Twilio (failover supported)
 * - Email providers: Resend / AWS SES / SMTP
 * - Storage: Cloudflare R2 / S3-compatible object storage
 * - Geo/Maps: Geoapify / OpenStreetMap
 * - Contact info: dynamically read from SystemSetting (support_email, privacy_email, support_phone, official_website)
 * - Commission/VAT/Reserve rates: referenced as configurable platform schedules (never invented!)
 */

import type { LegalAudience, LegalDocumentType } from '@prisma/client';

export interface DefaultLegalDocumentSpec {
  audience: LegalAudience;
  type: LegalDocumentType;
  slug: string;
  versionLabel: string;
  effectiveAt: string;
  titleAr: string;
  titleEn: string;
  summaryAr: string;
  summaryEn: string;
  contentHtmlAr: string;
  contentHtmlEn: string;
}

export const DEFAULT_LEGAL_DOCUMENTS: DefaultLegalDocumentSpec[] = [
  // ═══════════════════════════════════════════════════════════════
  // 1. CUSTOMER PRIVACY POLICY
  // ═══════════════════════════════════════════════════════════════
  {
    audience: 'CUSTOMER',
    type: 'PRIVACY_POLICY',
    slug: 'customer-privacy-policy',
    versionLabel: '1.0',
    effectiveAt: '2026-12-20T00:00:00.000Z',
    titleAr: 'سياسة الخصوصية وحماية البيانات — تطبيق العملاء',
    titleEn: 'Privacy Policy — Customer App',
    summaryAr:
      'توضح هذه السياسة كيفية جمع واستخدام وحماية البيانات الشخصية للعملاء عند استخدام منصة وتطبيق سوقناا للتسوق متعدد البائعين.',
    summaryEn:
      'This policy explains how SOUQNAA collects, uses, stores, and protects customers’ personal information across our multi-vendor marketplace.',
    contentHtmlAr: `
<section id="section-1">
  <h2>1. المقدمة</h2>
  <p>تلتزم منصة <strong>سوقناا (SOUQNAA)</strong> بحماية خصوصية العملاء وضمان شفافية التعامل مع البيانات الشخصية عند استخدام تطبيق سوقناا للعملاء أو الخدمات المرتبطة به. توضح هذه السياسة أنواع المعلومات التي نجمعها (الإلزامية والاختيارية)، وأغراض معالجتها، والجهات التي قد نشاركها معها، والحقوق المتاحة لك للتحكم في بياناتك وحذف حسابك.</p>
</section>
<section id="section-2">
  <h2>2. البيانات التي نجمعها</h2>
  <p>نميّز بوضوح بين البيانات <strong>الإلزامية</strong> اللازمة لتشغيل الحساب وتنفيذ الطلبات، والبيانات <strong>الاختيارية</strong> التي تختار تقديمها لتحسين تجربتك.</p>
  <h3>أ. المعلومات الشخصية</h3>
  <ul>
    <li>الاسم الكامل (إلزامي لإنشاء الحساب وتوصيل الطلبات).</li>
    <li>رقم الهاتف المحمول (إلزامي للتحقق عبر رمز OTP وإشعارات التوصيل).</li>
    <li>عنوان البريد الإلكتروني (إلزامي أو اختياري حسب طريقة التسجيل المختارة).</li>
    <li>بيانات المصادقة ومعرّفات الحساب، بما في ذلك ربط حسابات تسجيل الدخول الاجتماعي عند اختيارك ذلك (إلزامي للمصادقة).</li>
    <li>الصورة الشخصية (اختيارية).</li>
  </ul>
  <h3>ب. بيانات الموقع والعنوان</h3>
  <ul>
    <li>الدولة والمحافظة والمدينة والحي والشارع وتفاصيل عنوان التوصيل (إلزامية عند إتمام الطلبات الفعلية).</li>
    <li>إحداثيات الخريطة (اختيارية وتُقدَّم بموافقتك لتسهيل تحديد موقع التسليم).</li>
    <li>أذونات الموقع الجغرافي في الجهاز (اختيارية وتُطلب فقط عند استخدام ميزة تحديد العنوان على الخريطة أو البحث المكاني).</li>
  </ul>
  <h3>ج. بيانات الطلبات والمعاملات</h3>
  <ul>
    <li>المنتجات المشتراة ومحتويات سلة التسوق وبيانات إتمام الطلب (إلزامية لتنفيذ الشراء).</li>
    <li>سجل الطلبات وتفاصيل التوصيل وتتبع الشحنات.</li>
    <li>طريقة الدفع المختارة وأرقام المراجع الخاصة بالمعاملات. لا يقوم تطبيق سوقناا بتخزين الأرقام السرية للبطاقات أو المحافظ.</li>
    <li>سجلات الإلغاء والاسترجاع والاسترداد المالي والنزاعات.</li>
  </ul>
  <h3>د. البيانات التقنية ومعلومات الجهاز</h3>
  <ul>
    <li>نوع الجهاز ونظام التشغيل وإصدار التطبيق.</li>
    <li>معرّفات الجهاز ورمز إشعارات الدفع عند تفعيل الإشعارات.</li>
    <li>عنوان بروتوكول الإنترنت (IP) وبيانات الجلسة لأغراض الأمان ومنع الاحتيال.</li>
    <li>سجلات الأداء والتشخيص وتقارير الأعطال عند توفرها.</li>
  </ul>
  <h3>هـ. بيانات التواصل</h3>
  <ul>
    <li>محادثات خدمة العملاء والتذاكر المرسلة لفريق الدعم.</li>
    <li>المحادثات مع المتاجر بشأن الطلبات أو المنتجات.</li>
    <li>الإشعارات وتفضيلات الإشعارات، إضافة إلى الملاحظات والشكاوى والتقييمات (اختيارية).</li>
  </ul>
  <h3>و. بيانات الاستخدام والتفضيلات</h3>
  <ul>
    <li>التفاعلات داخل التطبيق وسجل البحث وتصفح المنتجات (يمكنك التحكم بحفظ سجل البحث من إعدادات الخصوصية).</li>
    <li>المفضلة والمتاجر المتابعة وتفضيلات التسوق (اختيارية).</li>
  </ul>
</section>
<section id="section-3">
  <h2>3. كيف نستخدم بياناتك</h2>
  <ul>
    <li>إنشاء حسابات العملاء وإدارتها والمصادقة على الدخول.</li>
    <li>معالجة الطلبات والمشتريات وربط العملاء بالبائعين المستقلين.</li>
    <li>احتساب رسوم التوصيل وترتيب الشحن وتتبع الطلبات.</li>
    <li>معالجة المدفوعات عبر القنوات والمحافظ المدعومة وإدارة الاسترجاع والإلغاء.</li>
    <li>إرسال رموز التحقق (OTP) وإشعارات حالة الطلبات والتوصيل.</li>
    <li>تقديم الدعم الفني وحل الشكاوى والنزاعات.</li>
    <li>اكتشاف الاحتيال والأنشطة المشبوهة ومنع إساءة الاستخدام وحماية أمان المنصة.</li>
    <li>تحسين أداء التطبيق وتجربة المستخدم والامتثال للمتطلبات القانونية المعمول بها.</li>
  </ul>
</section>
<section id="section-4">
  <h2>4. مع من نشارك البيانات</h2>
  <div class="legal-notice"><p><strong>التزام الخصوصية:</strong> لا تبيع سوقناا بياناتك الشخصية لأي طرف ثالث لأغراض تسويقية أو إعلانية.</p></div>
  <p>قد نشارك الحد الأدنى اللازم فقط من البيانات مع الجهات التالية لتقديم الخدمة:</p>
  <ul>
    <li><strong>البائعون (المتاجر المستقلة):</strong> البيانات اللازمة لتجهيز وتنفيذ طلبك فقط.</li>
    <li><strong>مزودو التوصيل والمناديب:</strong> اسم المستلم ورقم الهاتف وعنوان التوصيل لتسليم الشحنة.</li>
    <li><strong>مزودو خدمات الدفع والمحافظ الإلكترونية:</strong> بيانات التحقق المرجعية اللازمة لمعالجة الدفع أو الاسترداد عند اختيار الدفع الإلكتروني.</li>
    <li><strong>مزودو الرسائل القصيرة والبريد الإلكتروني:</strong> لإرسال رموز OTP وإشعارات الحساب والطلبات (وفق المزودين المفعّلين فعلياً في المنصة، مثل خدمات SMS وخدمات البريد المعتمدة).</li>
    <li><strong>مزودو الاستضافة والبنية التحتية والتخزين السحابي:</strong> لتشغيل المنصة وتخزين الملفات والصور بشكل آمن.</li>
    <li><strong>مزودو الخرائط وتحديد المواقع:</strong> عند استخدام تحديد العنوان الجغرافي أو احتساب المسافات.</li>
    <li><strong>مزودو الأمان والتشخيص والتحليلات:</strong> عند تفعيلها لحماية المنصة وتحسين استقرارها.</li>
    <li><strong>الجهات الحكومية أو القضائية المختصة:</strong> عند وجود إلزام قانوني أو أمر رسمي واجب التنفيذ.</li>
  </ul>
</section>
<section id="section-5">
  <h2>5. الاحتفاظ بالبيانات</h2>
  <p>نحتفظ بالبيانات الشخصية فقط للمدة اللازمة للأغراض التالية:</p>
  <ul>
    <li>إدارة الحساب وتقديم الخدمات.</li>
    <li>تنفيذ الطلبات والتسويات المالية وعمليات الاسترجاع وحل النزاعات.</li>
    <li>منع الاحتيال والاحتفاظ بسجلات الأمان والتدقيق.</li>
    <li>الامتثال للالتزامات القانونية والتنظيمية والمحاسبية.</li>
  </ul>
  <div class="legal-warning"><p>إن إغلاق أو حذف حسابك لا يؤدي تلقائياً إلى حذف سجلات الطلبات أو المعاملات المالية أو سجلات التدقيق التي يلزم الاحتفاظ بها بموجب القانون أو لحماية الحقوق المالية.</p></div>
</section>
<section id="section-6">
  <h2>6. حقوقك وحذف الحساب</h2>
  <ul>
    <li>طلب الاطلاع على بياناتك الشخصية أو استخراج نسخة منها عبر ميزة تصدير البيانات.</li>
    <li>طلب تصحيح البيانات غير الدقيقة من إعدادات الملف الشخصي أو عبر الدعم.</li>
    <li>طلب حذف حسابك والبيانات الشخصية المؤهلة للحذف.</li>
    <li>إدارة تفضيلات الإشعارات والتواصل وسجل البحث.</li>
    <li>سحب الأذونات الاختيارية (مثل الموقع أو الكاميرا أو الإشعارات) في أي وقت عبر إعدادات الجهاز.</li>
    <li>التواصل مع فريق حماية الخصوصية بشأن أي استفسار أو شكوى.</li>
  </ul>
  <p>يتبع حذف الحساب مساراً موثقاً يشترط: المصادقة على الحساب، والاطلاع على عواقب الحذف، والتحقق من عدم وجود طلبات قيد التنفيذ أو طلبات استرجاع أو نزاعات أو التزامات مالية معلقة، والتأكيد الصريح قبل إرسال الطلب، وعرض حالة الطلب مع توضيح الاستثناءات القانونية للاحتفاظ بالسجلات.</p>
</section>
<section id="section-7">
  <h2>7. الأمان وحماية البيانات</h2>
  <p>تطبّق سوقناا تدابير تقنية وتنظيمية معقولة لحماية بياناتك، تشمل الاتصال المشفّر عبر بروتوكول HTTPS/TLS، والمصادقة الآمنة برموز JWT وجلسات قابلة للإلغاء، وتشفير كلمات المرور بتجزئة آمنة، وضبط صلاحيات الوصول حسب الأدوار (RBAC)، وفصل الملفات الخاصة عن الروابط العامة، والمراقبة الأمنية وكشف الأنشطة المشبوهة، وتحديثات الأمان الدورية.</p>
</section>
<section id="section-8">
  <h2>8. الأطفال</h2>
  <p>تطبيق سوقناا غير مخصص للأطفال دون الحد الأدنى للسن المسموح به قانوناً لإبرام التعاملات (18 عاماً أو بإشراف ولي الأمر حيث يجيز القانون). إذا اعتقد ولي أمر أن طفلاً قد قدّم بيانات شخصية دون موافقته، يُرجى التواصل معنا عبر قناة دعم الخصوصية الموضحة أدناه لمراجعة البيانات واتخاذ الإجراء المناسب.</p>
</section>
<section id="section-9">
  <h2>9. تقنيات التتبع وإدارة الجلسات</h2>
  <p>لا يستخدم التطبيق الأصلي (Native App) ملفات تعريف ارتباط المتصفح التقليدية كوسيلة أساسية للتتبع، بل يعتمد على آليات إدارة الجلسات الآمنة والتخزين المحلي وتفضيلات المستخدم وتقنيات التشخيص وتحليلات الأداء والتوصيات داخل المنصة حيث تكون مفعّلة. يمكنك التحكم في تفضيلات سجل البحث والتوصيات من إعدادات الخصوصية.</p>
</section>
<section id="section-10">
  <h2>10. نقل البيانات دولياً</h2>
  <p>قد تتم معالجة أو تخزين بعض البيانات في خوادم أو لدى مزودي بنية تحتية وخدمات تقنية يقع مقرها خارج بلد إقامتك، وذلك بالقدر اللازم لتشغيل المنصة وبمراعاة الضمانات الأمنية والتعاقدية والمتطلبات القانونية المعمول بها.</p>
</section>
<section id="section-11">
  <h2>11. التعديلات على سياسة الخصوصية</h2>
  <p>قد نقوم بتحديث هذه السياسة من وقت لآخر، مع عرض رقم الإصدار وتاريخ السريان وآخر تحديث بوضوح في أعلى الصفحة. وفي حال إجراء تغييرات جوهرية، سنخطر العملاء بالوسائل المناسبة داخل التطبيق أو عبر قنوات التواصل المعتمدة حيثما يكون ذلك مطلوباً أو مناسباً.</p>
</section>
<section id="section-12">
  <h2>12. تواصل معنا</h2>
  <p>للاستفسارات المتعلقة بالخصوصية وحماية البيانات أو لممارسة حقوقك، يمكنك التواصل عبر القنوات الرسمية المعتمدة والمدارة مركزياً في إعدادات المنصة (البريد الإلكتروني للخصوصية، بريد الدعم، الموقع الرسمي، والمحادثة المباشرة داخل التطبيق).</p>
</section>`.trim(),
    contentHtmlEn: `
<section id="section-1">
  <h2>1. Introduction</h2>
  <p><strong>SOUQNAA</strong> is committed to protecting customer privacy and handling personal information transparently when you use the SOUQNAA Customer App and related services. This Privacy Policy explains what information we collect (distinguishing required from optional data), how we use and store it, who we may share it with, and your rights including account deletion.</p>
</section>
<section id="section-2">
  <h2>2. Data We Collect</h2>
  <p>We distinguish between <strong>required</strong> information needed to operate your account and fulfill orders, and <strong>optional</strong> information you choose to provide.</p>
  <h3>A. Personal Information</h3>
  <ul>
    <li>Full name (required for account creation and order delivery).</li>
    <li>Phone number (required for OTP verification and delivery notifications).</li>
    <li>Email address (required or optional depending on your chosen sign-in method).</li>
    <li>Account credentials and authentication identifiers, including linked social login providers if you choose to connect them (required for authentication).</li>
    <li>Profile photo (optional).</li>
  </ul>
  <h3>B. Location and Address Information</h3>
  <ul>
    <li>Country, governorate, city, neighborhood, street, and delivery address details (required for physical order fulfillment).</li>
    <li>Map coordinates (optional, provided voluntarily to improve delivery accuracy).</li>
    <li>Device location permissions (optional, requested only when using map pin selection or location-based features).</li>
  </ul>
  <h3>C. Order and Transaction Information</h3>
  <ul>
    <li>Purchased products, shopping cart, and checkout details (required to complete orders).</li>
    <li>Order history and delivery tracking details.</li>
    <li>Selected payment method and transaction reference numbers. SOUQNAA does not store card or wallet PINs.</li>
    <li>Refund, cancellation, and dispute records.</li>
  </ul>
  <h3>D. Device and Technical Information</h3>
  <ul>
    <li>Device type, operating system, and app version.</li>
    <li>Device identifiers and push notification token when notifications are enabled.</li>
    <li>IP address and session metadata for security and fraud prevention.</li>
    <li>Diagnostic information, crash reports, and performance logs where available.</li>
  </ul>
  <h3>E. Communication Information</h3>
  <ul>
    <li>Customer support conversations and tickets.</li>
    <li>Order and product inquiries exchanged with sellers.</li>
    <li>Notifications and notification preferences, as well as feedback, complaints, and reviews (optional).</li>
  </ul>
  <h3>F. Usage Information</h3>
  <ul>
    <li>App interactions, search history, and product browsing activity (you can manage search history saving in privacy settings).</li>
    <li>Favorites/wishlist, followed stores, and shopping preferences (optional).</li>
  </ul>
</section>
<section id="section-3">
  <h2>3. How We Use Your Data</h2>
  <ul>
    <li>Create and manage customer accounts and authenticate users.</li>
    <li>Process orders and connect customers with independent sellers.</li>
    <li>Calculate delivery fees, arrange delivery, and provide order tracking.</li>
    <li>Process payments through supported providers and manage refunds and cancellations.</li>
    <li>Send OTP verification messages and order/delivery notifications.</li>
    <li>Provide customer support and resolve complaints or disputes.</li>
    <li>Detect fraud and suspicious activities, prevent abuse, and protect platform security.</li>
    <li>Improve app performance and user experience and comply with applicable legal requirements.</li>
  </ul>
</section>
<section id="section-4">
  <h2>4. Who We Share Data With</h2>
  <div class="legal-notice"><p><strong>Privacy Commitment:</strong> SOUQNAA does not sell your personal information to third parties for advertising or marketing.</p></div>
  <p>We share only the minimum necessary information with:</p>
  <ul>
    <li><strong>Sellers (independent merchants):</strong> information required to prepare and fulfill your order.</li>
    <li><strong>Delivery providers and drivers:</strong> recipient name, phone number, and delivery address needed to complete delivery.</li>
    <li><strong>Payment service providers:</strong> transaction references needed to verify payments or issue refunds when you select electronic payment.</li>
    <li><strong>SMS and email providers:</strong> contact details required to deliver OTP codes and transactional notifications through currently active platform providers.</li>
    <li><strong>Hosting, infrastructure, and cloud storage providers:</strong> to run the platform and store assets securely.</li>
    <li><strong>Map and geocoding providers:</strong> when you use map selection or distance-based delivery calculation.</li>
    <li><strong>Security, analytics, and diagnostic providers:</strong> where enabled to protect stability and prevent abuse.</li>
    <li><strong>Government authorities:</strong> only when legally required by applicable law or valid official order.</li>
  </ul>
</section>
<section id="section-5">
  <h2>5. Data Retention</h2>
  <p>We retain personal information only for as long as necessary for:</p>
  <ul>
    <li>Account management and service delivery.</li>
    <li>Order fulfillment, financial settlements, refunds, and disputes.</li>
    <li>Fraud prevention, security, and audit records.</li>
    <li>Legal, tax, and regulatory obligations.</li>
  </ul>
  <div class="legal-warning"><p>Deleting your account does not erase legally required transaction, financial, or audit records that must be retained under applicable law or to resolve obligations.</p></div>
</section>
<section id="section-6">
  <h2>6. Your Rights and Account Deletion</h2>
  <ul>
    <li>Request access to and export a copy of your personal information.</li>
    <li>Request correction of inaccurate information via profile settings or support.</li>
    <li>Request account deletion and deletion of eligible personal information.</li>
    <li>Manage notification and communication preferences.</li>
    <li>Withdraw optional device permissions (location, camera, notifications) at any time in device settings.</li>
    <li>Contact SOUQNAA regarding privacy concerns.</li>
  </ul>
  <p>Account deletion follows a verified workflow: authentication, explanation of consequences, automated check for outstanding orders, refunds, disputes, or financial obligations, explicit confirmation before submission, request status display, and notice of legal retention exceptions.</p>
</section>
<section id="section-7">
  <h2>7. Security</h2>
  <p>SOUQNAA implements reasonable technical and organizational safeguards including encrypted network communication (HTTPS/TLS), secure authentication with revocable sessions, hashed passwords, role-based access control (RBAC), separation of private documents from public storage paths, suspicious activity monitoring, and periodic security updates.</p>
</section>
<section id="section-8">
  <h2>8. Children</h2>
  <p>SOUQNAA is not intended for children below the minimum age permitted by applicable law (18 years old, or under parental/guardian supervision where permitted). Parents or guardians who believe a child has submitted personal information may contact privacy support so we can review and address the request.</p>
</section>
<section id="section-9">
  <h2>9. Cookies and Tracking Technologies</h2>
  <p>The native mobile app does not rely on traditional browser cookies for tracking. Instead, it uses secure session management, local preferences storage, and diagnostic/performance technologies where enabled. Web interfaces may use essential session storage required for operation.</p>
</section>
<section id="section-10">
  <h2>10. International Data Transfers</h2>
  <p>Data may be processed or stored in infrastructure or service-provider locations outside your country of residence, subject to applicable safeguards and legal requirements.</p>
</section>
<section id="section-11">
  <h2>11. Changes to This Privacy Policy</h2>
  <p>We may update this policy from time to time. The updated version, effective date, and last updated date are displayed prominently. Where legally required or appropriate, we will notify customers of significant changes.</p>
</section>
<section id="section-12">
  <h2>12. Contact Us</h2>
  <p>For privacy inquiries or data rights requests, please use the verified official contact channels centrally configured in the Legal &amp; Privacy Center (privacy support email, general support email, official website, and in-app support chat).</p>
</section>`.trim(),
  },

  // ═══════════════════════════════════════════════════════════════
  // 2. CUSTOMER TERMS & CONDITIONS
  // ═══════════════════════════════════════════════════════════════
  {
    audience: 'CUSTOMER',
    type: 'TERMS_CONDITIONS',
    slug: 'customer-terms-conditions',
    versionLabel: '1.0',
    effectiveAt: '2026-12-20T00:00:00.000Z',
    titleAr: 'الشروط والأحكام — تطبيق العملاء',
    titleEn: 'Terms & Conditions — Customer App',
    summaryAr:
      'الشروط والأحكام المنظمة لاستخدام العملاء لمنصة سوقناا كسوق إلكتروني متعدد البائعين، بما في ذلك الطلبات والدفع والتوصيل وسياسة الاسترجاع المعتمدة (14 يوماً افتراضياً).',
    summaryEn:
      'Terms and conditions governing customer use of SOUQNAA as a multi-vendor marketplace, including orders, payments, delivery, and the configurable 14-day default return window.',
    contentHtmlAr: `
<section id="section-1"><h2>1. المقدمة والقبول</h2><p>مرحباً بك في <strong>سوقناا (SOUQNAA)</strong>. باستخدامك لتطبيق العملاء أو خدمات المنصة فإنك توافق على الالتزام بهذه الشروط والأحكام. إذا لم توافق على أي بند، يُرجى التوقف عن استخدام الخدمة.</p></section>
<section id="section-2"><h2>2. التعريفات</h2><ul><li><strong>المنصة / سوقناا:</strong> السوق الإلكتروني متعدد البائعين والتطبيقات والخدمات المرتبطة به.</li><li><strong>العميل:</strong> كل شخص ينشئ حساباً أو يشتري منتجات عبر التطبيق.</li><li><strong>البائع:</strong> التاجر أو المتجر المستقل المعتمد الذي يعرض ويبيع منتجاته عبر سوقناا.</li><li><strong>الطلب:</strong> أمر الشراء المرسل من العميل عبر التطبيق.</li></ul></section>
<section id="section-3"><h2>3. الأهلية وتسجيل الحساب</h2><p>يشترط لإنشاء حساب وإجراء عمليات شراء أن يكون عمرك 18 عاماً فأكثر أو أن يتم الاستخدام بإشراف ولي الأمر حيث يجيز القانون. يلتزم العميل بتقديم بيانات صحيحة ودقيقة ومحدّثة.</p></section>
<section id="section-4"><h2>4. أمان الحساب والمسؤوليات</h2><p>أنت مسؤول عن الحفاظ على سرية بيانات الدخول ورموز التحقق (OTP) وعن جميع الأنشطة التي تتم عبر حسابك، ويجب إخطار الدعم فوراً عند الاشتباه بأي وصول غير مصرح به.</p></section>
<section id="section-5"><h2>5. مسؤوليات العميل</h2><p>يلتزم العميل بتقديم عنوان توصيل دقيق، والرد على تواصل مندوب التوصيل أو الدعم، والالتزام بسداد قيمة الطلبات المؤكدة، وعدم إساءة استخدام سياسات الإلغاء أو الاسترجاع.</p></section>
<section id="section-6"><h2>6. خدمات السوق الإلكتروني</h2><div class="legal-notice"><p>تعمل سوقناا كسوق إلكتروني متعدد البائعين يربط العملاء ببائعين مستقلين. لا تقوم سوقناا بتصنيع أو امتلاك كل منتج يعرضه البائعون، وتقع مسؤولية مطابقة المنتج وجودته والضمانات المرفقة به على البائع المعني مع إتاحة آليات حماية المشتري وحل النزاعات.</p></div></section>
<section id="section-7"><h2>7. المنتجات ومعلوماتها</h2><p>يحرص البائعون على دقة الأوصاف والصور والمواصفات. قد تختلف الألوان الطفيفة حسب شاشة الجهاز. في حال وجود خطأ جوهري أو عدم مطابقة، يحق للعميل الاعتراض عبر نظام الاسترجاع والنزاعات.</p></section>
<section id="section-8"><h2>8. الأسعار والعملة</h2><p>تُعرض الأسعار بالعملة الافتراضية للمنصة (الريال اليمني YER أو العملة المحددة للعرض) وفق إعدادات النظام. تُحتسب أي ضرائب أو رسوم توصيل أو خصومات بشكل شفاف قبل تأكيد الطلب.</p></section>
<section id="section-9"><h2>9. الطلبات وتأكيد الطلب</h2><p>يُعد تقديم الطلب عرض شراء يخضع لقبول البائع وتوفر المخزون وإتمام التحقق من الدفع (عند الدفع الإلكتروني). يصدر رقم مرجعي للطلب وتُرسل إشعارات تحديث الحالة تباعاً.</p></section>
<section id="section-10"><h2>10. إلغاء الطلبات</h2><p>يمكن طلب إلغاء الطلب قبل دخوله مرحلة الشحن أو التسليم وفق حالة الطلب الفعلية في النظام. تخضع الطلبات التي بدأ تجهيزها أو شحنها لموافقة البائع أو سياسة الإلغاء والإرجاع.</p></section>
<section id="section-11"><h2>11. المدفوعات ومزودو الدفع</h2><p>تشمل القنوات المدعومة حسب التفعيل الحالي في المنصة: الدفع عند الاستلام، محفظة سوقناا (SOUQNAAPAY)، والمحافظ والخدمات المالية الإلكترونية المحلية المعتمدة (مثل الكريمي، كاش باي، ون كاش، جوالي، جيب، محفظة اليمن) وفق التفعيل الإداري لكل قناة.</p></section>
<section id="section-12"><h2>12. الدفع عند الاستلام (COD)</h2><p>يُتاح الدفع عند الاستلام وفق أهلية الحساب والمنطقة وقيمة الطلب. تحتفظ سوقناا بحق تقييد خدمة الدفع عند الاستلام مؤقتاً للحسابات التي تكرر رفض الاستلام أو عدم الرد دون مبرر.</p></section>
<section id="section-13"><h2>13. التوصيل والشحن</h2><p>يتم التوصيل عبر نموذج هجين يشمل أسطول أو شركاء التوصيل المعتمدين لدى سوقناا أو التوصيل من قِبل البائع أو الشحن بين المحافظات حسب نوع المنتج والمسار.</p></section>
<section id="section-14"><h2>14. رسوم التوصيل والمنتجات الثقيلة والضخمة</h2><p>تُحتسب رسوم التوصيل تلقائياً بناءً على المنطقة، المسافة، الوزن، الأبعاد، وفئة الشحن. قد تتطلب المنتجات الثقيلة أو الضخمة (مثل مواد البناء، الأجهزة الكبيرة، البلاط، الرخام، أو المعدات) آلية نقل خاصة أو عرض سعر يدوي يُعرض للموافقة قبل إتمام الطلب.</p></section>
<section id="section-15"><h2>15. تأخر التوصيل وفشل التسليم</h2><p>أوقات التوصيل المعروضة تقديرية وقد تتأثر بالطقس أو الطرق أو ظروف البائع. عند تعذر التسليم بسبب عدم توفر العميل أو عدم صحة العنوان، قد يُعاد جدولة التوصيل أو يُلغى الطلب وفق السياسة التشغيلية.</p></section>
<section id="section-16"><h2>16. الإرجاع والاسترداد</h2><div class="legal-notice"><p>المهلة الافتراضية المطبّقة في النظام لتقديم طلب الاسترجاع أو الاسترداد هي <strong>14 يوماً من تاريخ تسليم الطلب</strong> (ما لم تنص سياسة استرجاع مخصصة للمنتج أو إعدادات المنصة المعتمدة على مدة مختلفة). تُقيَّم الطلبات وفق حالة المنتج والأدلة المقدمة وأحكام الاستثناءات (مثل السلع الرقمية أو القابلة للتلف).</p></div></section>
<section id="section-17"><h2>17. النزاعات والشكاوى</h2><p>في حال عدم التوافق بين العميل والبائع حول طلب أو استرجاع، يحق للعميل تصعيد النزاع لإدارة النزاعات في سوقناا لمراجعة الأدلة وإصدار قرار محايد وفق السياسات المعتمدة.</p></section>
<section id="section-18"><h2>18. العروض والخصومات والقسائم</h2><p>تخضع القسائم والعروض الترويجية وعروض الفلاش لشروط الاستخدام والصلاحية والحد الأدنى للطلب والكميات المتاحة، ولا يجوز التلاعب بها أو إنشاء حسابات متعددة لإساءة استخدامها.</p></section>
<section id="section-19"><h2>19. محفظة العميل (إن كانت مفعّلة)</h2><p>عند تفعيل محفظة سوقناا، تُستخدم لأرصدة الاسترداد والمدفوعات الداخلية وفق سجل معاملات موثق، وتخضع لضوابط التحقق ومكافحة الاحتيال وإدارة التسويات المعتمدة.</p></section>
<section id="section-20"><h2>20. الأنشطة المحظورة</h2><p>يُحظر تقديم بيانات مزيفة، أو الاحتيال المالي، أو إساءة استخدام نظام التقييمات أو الدردشة أو القسائم، أو محاولة اختراق المنصة أو تعطيلها أو استخدامها لأغراض مخالفة للقانون.</p></section>
<section id="section-21"><h2>21. منع الاحتيال وتعليق الحساب</h2><p>تحتفظ سوقناا بحق تعليق أو تقييد الحساب مؤقتاً أو دائماً عند اكتشاف نشاط مشبوه أو احتيالي أو مخالفة جسيمة لهذه الشروط، لحماية العملاء والبائعين وسلامة المنصة.</p></section>
<section id="section-22"><h2>22. الملكية الفكرية</h2><p>جميع العلامات التجارية والتصاميم والشعارات والبرمجيات الخاصة بسوقناا مملوكة للمنصة أو مرخصة لها. وتبقى الحقوق الفكرية الخاصة بمنتجات البائعين مملوكة لأصحابها.</p></section>
<section id="section-23"><h2>23. خدمات الأطراف الثالثة</h2><p>قد تعتمد المنصة على خدمات خارجية مثل مزودي الدفع والخرائط والرسائل القصيرة والبريد الإلكتروني وشركاء التوصيل. وتخضع استخداماتك لتلك الخدمات أيضاً لسياساتهم وشروطهم حيث ينطبق.</p></section>
<section id="section-24"><h2>24. حدود المسؤولية</h2><p>تُقدَّم خدمات المنصة بقدر معقول من العناية المهنية. وبحد أقصى ما يسمح به القانون، لا تتحمل سوقناا مسؤولية الأضرار غير المباشرة أو التبعية الناتجة عن تأخر أطراف ثالثة أو أخطاء المستخدم أو استخدام المنتجات خارج الغرض المخصص لها.</p></section>
<section id="section-25"><h2>25. القوة القاهرة</h2><p>لا تُعد المنصة مخلة بالتزاماتها عند التأخير أو التعذر الناتج عن ظروف خارجة عن السيطرة المعقولة كالكوارث الطبيعية أو انقطاع الشبكات أو القيود الرسمية أو الاضطرابات الأمنية.</p></section>
<section id="section-26"><h2>26. تعديل الشروط</h2><p>يجوز لسوقناا تحديث هذه الشروط مع عرض رقم الإصدار وتاريخ السريان. وفي حال وجود تغييرات جوهرية، قد نطلب منك مراجعة الإصدار الجديد والموافقة الصريحة عليه قبل مواصلة استخدام الخدمات.</p></section>
<section id="section-27"><h2>27. القانون الحاكم وفض النزاعات</h2><p>تخضع هذه الشروط للقوانين والأنظمة المعمول بها في بلد تشغيل المنصة (الجمهورية اليمنية)، وتُحل النزاعات ودياً أولاً عبر مركز الدعم والوساطة ثم أمام الجهات القضائية المختصة.</p></section>
<section id="section-28"><h2>28. معلومات التواصل</h2><p>للاستفسارات أو الشكاوى، يُرجى استخدام قنوات الدعم الرسمية المدارة مركزياً في التطبيق والموقع الرسمي.</p></section>`.trim(),
    contentHtmlEn: `
<section id="section-1"><h2>1. Introduction and Acceptance</h2><p>Welcome to <strong>SOUQNAA</strong>. By accessing or using the Customer App and related marketplace services, you agree to be bound by these Terms &amp; Conditions. If you disagree with any part, please discontinue use of the service.</p></section>
<section id="section-2"><h2>2. Definitions</h2><ul><li><strong>Platform / SOUQNAA:</strong> the multi-vendor e-commerce marketplace, mobile apps, and related services.</li><li><strong>Customer:</strong> any user who creates an account or places orders through the app.</li><li><strong>Seller:</strong> an independent merchant approved to list and sell products on SOUQNAA.</li><li><strong>Order:</strong> a purchase request submitted by a Customer through the Platform.</li></ul></section>
<section id="section-3"><h2>3. Eligibility and Account Registration</h2><p>You must be at least 18 years old, or act under parental/guardian supervision where permitted by law, to register an account and place orders. You agree to provide accurate and up-to-date information.</p></section>
<section id="section-4"><h2>4. Account Security and Responsibilities</h2><p>You are responsible for maintaining the confidentiality of your credentials and OTP codes and for all activity under your account. Notify support immediately if you suspect unauthorized access.</p></section>
<section id="section-5"><h2>5. Customer Responsibilities</h2><p>Customers must provide accurate delivery addresses, remain reachable during delivery, pay for confirmed orders, and refrain from abusing cancellation, coupon, or return workflows.</p></section>
<section id="section-6"><h2>6. Marketplace Services</h2><div class="legal-notice"><p>SOUQNAA operates as a multi-vendor marketplace connecting customers with independent sellers. SOUQNAA does not manufacture or own every product listed by sellers; each seller is responsible for product authenticity, description accuracy, and applicable warranties, while SOUQNAA provides ordering, support, and dispute mediation tools.</p></div></section>
<section id="section-7"><h2>7. Products and Product Information</h2><p>Sellers are responsible for accurate titles, descriptions, images, and specifications. Minor color variations may occur across screens. Material mismatches may be submitted through the return/dispute workflow.</p></section>
<section id="section-8"><h2>8. Pricing and Currency</h2><p>Prices are shown in the platform default currency (YER or configured display currency). Applicable taxes, delivery fees, and discounts are displayed before order confirmation.</p></section>
<section id="section-9"><h2>9. Orders and Order Confirmation</h2><p>Placing an order constitutes an offer subject to seller acceptance, stock availability, and payment verification (for electronic payments). Confirmed orders receive a reference number and status notifications.</p></section>
<section id="section-10"><h2>10. Order Cancellation</h2><p>Cancellation requests may be submitted prior to shipment or dispatch based on the order’s current lifecycle status. Orders already in preparation or transit may require seller approval or follow the return policy.</p></section>
<section id="section-11"><h2>11. Payments and Payment Providers</h2><p>Supported payment channels (subject to active admin enablement) include Cash on Delivery, SOUQNAAPAY Wallet, and approved local electronic wallets/providers (such as Kuraimi, CashPay, OneCash, Jawali, Jaib, and Yemen Wallet).</p></section>
<section id="section-12"><h2>12. Cash on Delivery</h2><p>COD availability depends on account eligibility, delivery zone, and order value. SOUQNAA may temporarily restrict COD for accounts with repeated unexcused delivery refusals or failed attempts.</p></section>
<section id="section-13"><h2>13. Delivery and Shipping</h2><p>Delivery uses a hybrid model supporting SOUQNAA-managed/partner couriers, seller-arranged delivery, and inter-governorate shipping routes depending on product class and location.</p></section>
<section id="section-14"><h2>14. Delivery Fees and Heavy/Bulky Products</h2><p>Delivery fees are calculated based on zone, distance, weight, dimensions, and shipping class. Heavy or bulky items (e.g., tiles, marble, large appliances, doors, machinery, solar equipment, construction materials) may require specialized transport or a manual shipping quote approved before checkout.</p></section>
<section id="section-15"><h2>15. Delivery Delays and Failed Deliveries</h2><p>Estimated delivery times may be affected by traffic, weather, routes, or seller readiness. If delivery fails due to recipient unavailability or incorrect address details, orders may be rescheduled or cancelled under operational rules.</p></section>
<section id="section-16"><h2>16. Returns and Refunds</h2><div class="legal-notice"><p>The backend default return/refund request window is <strong>14 days from delivery date</strong> (unless a specific product/category policy or updated admin configuration states otherwise). Requests are reviewed based on item condition, submitted evidence, and policy exceptions (such as digital goods or perishables).</p></div></section>
<section id="section-17"><h2>17. Disputes and Complaints</h2><p>If a customer and seller cannot resolve a return or order issue directly, the customer may escalate the dispute to SOUQNAA Dispute Mediation for an impartial review based on available evidence.</p></section>
<section id="section-18"><h2>18. Promotions, Discounts and Coupons</h2><p>Coupons, vouchers, and flash sales are subject to validity periods, minimum spend thresholds, and stock limits. Abuse or multi-account manipulation may result in order cancellation or account restriction.</p></section>
<section id="section-19"><h2>19. Customer Wallet</h2><p>Where enabled, the SOUQNAAPAY customer wallet supports approved refunds and internal order payments with an auditable ledger subject to anti-fraud verification controls.</p></section>
<section id="section-20"><h2>20. Prohibited Activities</h2><p>You may not submit false information, commit payment fraud, manipulate reviews/ratings/coupons, abuse chat or support, attempt unauthorized access, or use the platform for unlawful purposes.</p></section>
<section id="section-21"><h2>21. Fraud Prevention and Account Suspension</h2><p>SOUQNAA reserves the right to restrict or suspend accounts upon detecting suspicious activity, fraud, or material breaches of these Terms.</p></section>
<section id="section-22"><h2>22. Intellectual Property</h2><p>SOUQNAA branding, logos, software, and interface designs belong to SOUQNAA or its licensors. Seller product trademarks and content remain the property of their respective owners.</p></section>
<section id="section-23"><h2>23. Third-Party Services</h2><p>The Platform relies on third-party services such as payment channels, mapping providers, SMS/email gateways, and couriers. Use of those services may also be governed by their respective terms.</p></section>
<section id="section-24"><h2>24. Limitation of Liability</h2><p>To the maximum extent permitted by applicable law, SOUQNAA is not liable for indirect or consequential damages arising from third-party delays, user error, or misuse of products outside their intended purpose.</p></section>
<section id="section-25"><h2>25. Force Majeure</h2><p>SOUQNAA is not in breach for delays or failures caused by events beyond reasonable control, including natural disasters, network outages, official restrictions, or civil disruptions.</p></section>
<section id="section-26"><h2>26. Changes to Terms</h2><p>We may update these Terms from time to time and display the new version and effective date. For material updates, we may require explicit review and acceptance before continuing to use certain services.</p></section>
<section id="section-27"><h2>27. Governing Law and Dispute Resolution</h2><p>These Terms are governed by the laws of the Republic of Yemen. Disputes are first addressed amicably through SOUQNAA support and mediation, and otherwise before competent local courts.</p></section>
<section id="section-28"><h2>28. Contact Information</h2><p>For questions or complaints, please use the centrally configured official support channels displayed in the Legal &amp; Privacy Center.</p></section>`.trim(),
  },

  // ═══════════════════════════════════════════════════════════════
  // 3. SELLER PRIVACY POLICY
  // ═══════════════════════════════════════════════════════════════
  {
    audience: 'SELLER',
    type: 'PRIVACY_POLICY',
    slug: 'seller-privacy-policy',
    versionLabel: '1.0',
    effectiveAt: '2026-12-20T00:00:00.000Z',
    titleAr: 'سياسة الخصوصية وحماية البيانات — بوابة التجار',
    titleEn: 'Seller Privacy Policy — Merchant Portal',
    summaryAr:
      'توضح هذه السياسة كيف تتعامل سوقناا مع بيانات البائعين والتجار والمتاجر ووثائق التوثيق والبيانات المالية والتشغيلية.',
    summaryEn:
      'This policy explains how SOUQNAA collects, uses, secures, and retains seller, merchant, store, verification, operational, and financial information.',
    contentHtmlAr: `
<section id="section-1"><h2>1. المقدمة</h2><p>توضح سياسة الخصوصية الخاصة بالتجار كيفية جمع واستخدام وتخزين وحماية المعلومات الشخصية والتجارية ومستندات التوثيق والبيانات المالية الخاصة بالبائعين عند استخدام <strong>بوابة تجار سوقناا</strong>.</p></section>
<section id="section-2"><h2>2. البيانات التي نجمعها</h2>
  <h3>أ. المعلومات الشخصية</h3><ul><li>اسم البائع الكامل، رقم الهاتف، البريد الإلكتروني، وبيانات المصادقة.</li></ul>
  <h3>ب. معلومات النشاط التجاري والمتجر</h3><ul><li>اسم المتجر ووصفه وعنوانه التجاري والشعار والصور وتفاصيل التواصل والتصنيف التجاري.</li></ul>
  <h3>ج. وثائق التوثيق والتحقق</h3><ul><li>وثائق إثبات الهوية (الوجه الأمامي والخلفي)، صورة السيلفي للتحقق، مستندات ملكية المتجر أو الرخصة التجارية، حالة التوثيق، وأسباب الرفض عند وجودها.</li></ul>
  <h3>د. البيانات التشغيلية</h3><ul><li>المنتجات والمخزون والأسعار والطلبات وسجلات التنفيذ ومحادثات العملاء وترتيبات التوصيل ومؤشرات أداء المتجر.</li></ul>
  <h3>هـ. البيانات المالية</h3><ul><li>سجلات المبيعات وحسابات العمولات وأرصدة المحفظة والإيداعات والسحوبات والاحتياطيات والتسويات والاستردادات ومراجع الدفع.</li></ul>
  <h3>و. البيانات التقنية</h3><ul><li>معلومات الجهاز والتطبيق وعناوين IP وجلسات الدخول وسجلات الأمان والتشخيص.</li></ul>
</section>
<section id="section-3"><h2>3. كيف نستخدم بياناتك</h2><ul><li>تسجيل البائعين وتوثيق الهوية والمتاجر وتفعيلها.</li><li>إدارة المتجر وعرض المنتجات وضبط المخزون.</li><li>معالجة الطلبات والتنسيق مع العملاء ومزودي التوصيل.</li><li>احتساب العمولات وإدارة المحفظة والاحتياطيات والسحوبات والتسويات المالية.</li><li>منع الاحتيال وحماية أمن الحساب والمنصة وتحسين الأداء والامتثال القانوني.</li></ul></section>
<section id="section-4"><h2>4. مع من نشارك البيانات</h2><p>قد نشارك البيانات الضرورية فقط مع العملاء (بيانات المتجر العامة وتفاصيل الطلب)، ومزودي التوصيل، ومزودي الدفع، ومزودي الرسائل القصيرة والبريد الإلكتروني، ومزودي الاستضافة والبنية التحتية، ومزودي التحقق إن وُجدوا، والجهات الرسمية عند الإلزام القانوني.</p><div class="legal-notice"><p><strong>صلاحيات الوصول لبيانات العملاء:</strong> يُمنح البائع فقط الحد الأدنى من بيانات العميل اللازم لتجهيز وتنفيذ الطلب، ولا يحق له الوصول لبيانات المصادقة أو كلمات المرور أو المحفظة الخاصة بالعميل أو استخدام البيانات لأغراض خارج تنفيذ الطلب.</p></div></section>
<section id="section-5"><h2>5. الاحتفاظ بالبيانات</h2><p>نحتفظ ببيانات حساب البائع، وسجلات التوثيق والمستندات التجارية، والطلبات، والمعاملات المالية والعمولات والتسويات، وسجلات الأمان والتدقيق للمدد اللازمة للامتثال المحاسبي والقانوني والتنظيمي وحل النزاعات.</p></section>
<section id="section-6"><h2>6. حقوق البائع وإغلاق الحساب</h2><p>يحق للبائع طلب الاطلاع على بياناته، وتحديث مستندات التوثيق، وطلب تصحيح البيانات، وتقديم استفسارات الخصوصية، وطلب إغلاق الحساب. قد يُؤجل أو يُقيّد إغلاق الحساب في حال وجود طلبات قائمة أو استرجاعات معلقة أو أرصدة غير مسوّاة أو التزامات مالية أو نزاعات أو متطلبات احتفاظ قانونية.</p></section>
<section id="section-7"><h2>7. الأمان</h2><p>نحمي حسابات البائعين ومستندات التوثيق (المخزنة في مسارات خاصة لا تُتاح للعموم) والبيانات المالية عبر الاتصال المشفر HTTPS/TLS، والصلاحيات المستندة للأدوار (RBAC)، والمصادقة الآمنة، والمراقبة الأمنية وسجلات التدقيق.</p></section>
<section id="section-8"><h2>8. السرية وحماية بيانات العملاء</h2><p>يلتزم البائع بالحفاظ على سرية كافة بيانات العملاء التي يصل إليها عبر المنصة، وعدم نسخها أو بيعها أو استخدامها في التسويق المباشر غير المصرح به أو مشاركتها مع أي طرف غير معني بتنفيذ الطلب.</p></section>
<section id="section-9"><h2>9. الأطفال</h2><p>بوابة التجار مخصصة حصراً للأشخاص الذين يبلغون السن القانوني لممارسة الأنشطة التجارية (18 عاماً فأكثر).</p></section>
<section id="section-10"><h2>10. التعديلات على السياسة</h2><p>يُعرض الإصدار المحدّث وتاريخ السريان داخل بوابة التجار، وسيتم إشعار البائعين بأي تعديلات جوهرية وفق الآليات المعتمدة.</p></section>
<section id="section-11"><h2>11. التواصل</h2><p>للاستفسارات الخاصة بالخصوصية أو دعم التجار، استخدم القنوات الرسمية المدارة مركزياً في مركز الشؤون القانونية والامتثال.</p></section>`.trim(),
    contentHtmlEn: `
<section id="section-1"><h2>1. Introduction</h2><p>This Seller Privacy Policy explains how <strong>SOUQNAA</strong> collects, uses, stores, protects, and retains personal, business, verification, operational, and financial information when merchants use the SOUQNAA Seller App and portal.</p></section>
<section id="section-2"><h2>2. Data We Collect</h2>
  <h3>A. Personal Information</h3><ul><li>Seller name, phone number, email address, and account credentials.</li></ul>
  <h3>B. Business Information</h3><ul><li>Store name, description, business address, logo and images, business contact details, and category.</li></ul>
  <h3>C. Verification Information</h3><ul><li>Identity documents (front/back), verification selfie, store ownership/business license documents, verification status, and rejection reasons where applicable.</li></ul>
  <h3>D. Operational Information</h3><ul><li>Products, inventory, prices, stock levels, orders, fulfillment records, customer communications, delivery arrangements, and store performance metrics.</li></ul>
  <h3>E. Financial Information</h3><ul><li>Sales records, commission calculations, wallet balances, deposits, withdrawals, reserves, settlements, refunds, adjustments, and payment references.</li></ul>
  <h3>F. Technical Information</h3><ul><li>Device and app info, IP addresses, login sessions, diagnostic and security logs.</li></ul>
</section>
<section id="section-3"><h2>3. How We Use Your Data</h2><ul><li>Seller registration, store verification, and activation.</li><li>Store management, product listing, and inventory tracking.</li><li>Order processing, customer communication, and delivery coordination.</li><li>Commission calculation, wallet management, withdrawals, reserves, and settlements.</li><li>Fraud prevention, account security, platform improvements, and legal compliance.</li></ul></section>
<section id="section-4"><h2>4. Who We Share Data With</h2><p>We share necessary data only with ordering customers (public store details and order items), delivery providers, payment providers, SMS and email gateways, hosting and infrastructure providers, verification providers if used, and legal authorities when required by law.</p><div class="legal-notice"><p><strong>Customer Data Access Scope:</strong> Sellers may access only the minimum customer details needed to fulfill orders. Authentication credentials, payment PINs, and unrelated customer records remain strictly restricted.</p></div></section>
<section id="section-5"><h2>5. Retention</h2><p>SOUQNAA retains seller account info, verification records, business documents, orders, financial transactions, commissions, settlements, and security/audit records for durations required for legal, tax, accounting, dispute resolution, and audit obligations.</p></section>
<section id="section-6"><h2>6. Seller Rights and Account Closure</h2><p>Sellers may request access to personal information, corrections, document updates, privacy inquiries, account closure, and deletion of eligible data. Account closure may be delayed or restricted by pending orders, outstanding customer refunds, unsettled balances, financial obligations, disputes, or legal retention requirements.</p></section>
<section id="section-7"><h2>7. Security</h2><p>Seller accounts, private verification documents (blocked from public static access), and financial data are protected via encrypted HTTPS/TLS transport, RBAC access controls, revocable session authentication, security monitoring, and audit logging.</p></section>
<section id="section-8"><h2>8. Confidentiality</h2><p>Sellers must safeguard the confidentiality of any customer information accessed through the Seller Platform and may never resell, export, or misuse it outside order fulfillment.</p></section>
<section id="section-9"><h2>9. Children</h2><p>The Seller Platform is restricted to legally eligible adults (18 years or older) authorized to conduct commercial activity.</p></section>
<section id="section-10"><h2>10. Changes to This Policy</h2><p>Updates will display a revised version number and effective date. Material changes will be communicated to sellers via in-app or official notification channels.</p></section>
<section id="section-11"><h2>11. Contact</h2><p>For seller privacy or compliance inquiries, use the verified official contact channels centrally displayed in the Legal &amp; Compliance Center.</p></section>`.trim(),
  },

  // ═══════════════════════════════════════════════════════════════
  // 4. SELLER TERMS & CONDITIONS (40 sections)
  // ═══════════════════════════════════════════════════════════════
  {
    audience: 'SELLER',
    type: 'TERMS_CONDITIONS',
    slug: 'seller-terms-conditions',
    versionLabel: '1.0',
    effectiveAt: '2026-12-20T00:00:00.000Z',
    titleAr: 'اتفاقية وشروط البائعين والتجار — بوابة التجار',
    titleEn: 'Seller Terms & Conditions — Merchant Agreement',
    summaryAr:
      'اتفاقية التجار المنظمة للانضمام والتوثيق وعرض المنتجات وتنفيذ الطلبات ونموذج التوصيل الهجين والعمولات والتسويات دون فرض نسب غير معتمدة.',
    summaryEn:
      'Comprehensive merchant agreement covering onboarding, verification, listings, fulfillment, hybrid delivery, commissions, wallet, settlements, and compliance.',
    contentHtmlAr: `
<section id="section-1"><h2>1. المقدمة والقبول</h2><p>تحكم هذه الاتفاقية علاقة التاجر/البائع المستقل بمنصة <strong>سوقناا (SOUQNAA)</strong> عند استخدام بوابة التجار أو البيع عبر السوق الإلكتروني متعدد البائعين.</p></section>
<section id="section-2"><h2>2. أهلية البائع</h2><p>يجب أن يكون البائع بالغاً سن الرشد (18 عاماً فأكثر) ومخولاً قانوناً بممارسة التجارة وبيع المنتجات المعروضة.</p></section>
<section id="section-3"><h2>3. تسجيل البائع</h2><p>يلتزم البائع بتقديم بيانات شخصية وتجارية صحيحة وكاملة عند التسجيل وتحديثها فوراً عند حدوث أي تغيير.</p></section>
<section id="section-4"><h2>4. توثيق الهوية والنشاط التجاري</h2><p>يخضع التاجر لإجراءات التحقق الرسمية المطلوبة من الإدارة (مثل وثائق الهوية وصورة التحقق ومستندات المتجر/الترخيص). قد يُرفض التوثيق مع توضيح أسباب الرفض وإتاحة إعادة الإرسال.</p></section>
<section id="section-5"><h2>5. اعتماد المتجر وتفعيله</h2><p>لا يصبح المتجر نشطاً بالكامل إلا بعد استيفاء شروط التوثيق وموافقة الإدارة وفق سياسات المنصة.</p></section>
<section id="section-6"><h2>6. أمان حساب البائع</h2><p>يتحمل البائع المسؤولية الكاملة عن حماية حسابه وكلمات المرور ورموز التحقق (OTP) وعن جميع العمليات الصادرة منه.</p></section>
<section id="section-7"><h2>7. دقة معلومات المتجر</h2><p>يجب أن تعكس بيانات المتجر وموقعه وأوقات عمله وسياسة الإغلاق المؤقت الواقع الفعلي بدقة.</p></section>
<section id="section-8"><h2>8. متطلبات عرض المنتجات</h2><p>يلتزم البائع بتقديم أوصاف ومواصفات ووحدات بيع وأبعاد وأوزان دقيقة وصادقة لكل منتج.</p></section>
<section id="section-9"><h2>9. تسعير المنتجات وتوفرها</h2><p>يتحمل البائع مسؤولية دقة الأسعار والعملة والخصومات وتوفر الكميات الفعلية في المخزون.</p></section>
<section id="section-10"><h2>10. إدارة المخزون</h2><p>يجب تحديث مستويات المخزون باستمرار لتفادي قبول طلبات لمنتجات غير متوفرة أو إلغائها المتكرر.</p></section>
<section id="section-11"><h2>11. صور المنتجات والملكية الفكرية</h2><p>يضمن البائع امتلاكه حقوق استخدام الصور والعلامات التجارية المعروضة وألا تنتهك حقوق أي طرف ثالث.</p></section>
<section id="section-12"><h2>12. المنتجات المحظورة والمقيدة</h2><p>يُحظر عرض أي سلع مقلدة أو غير مشروعة أو منتهية الصلاحية أو محظورة قانوناً أو مخالفة لسياسات سوقناا، وتخضع المنصة للحق في حذفها فوراً.</p></section>
<section id="section-13"><h2>13. قبول الطلبات وتنفيذها</h2><p>يلتزم البائع بمراجعة الطلبات الواردة وقبولها وتجهيزها في الوقت المحدد وعدم رفض الطلبات المؤكدة إلا لأسباب مبررة وموثقة.</p></section>
<section id="section-14"><h2>14. زمن تجهيز الطلبات</h2><p>تؤثر سرعة تجهيز الطلبات والتزام البائع بالمواعيد في مؤشرات أداء المتجر وتقييماته داخل المنصة.</p></section>
<section id="section-15"><h2>15. تحضير الطلب والتغليف</h2><p>يلتزم البائع بتغليف المنتجات بشكل آمن ومناسب لطبيعتها لحمايتها من التلف أثناء النقل، مع إرفاق تفاصيل الطلب الصحيحة.</p></section>
<section id="section-16"><h2>16. مسؤوليات التوصيل الخاصة بالبائع</h2><p>في الحالات التي يتولى فيها البائع التوصيل المباشر أو التسليم لشركة الشحن، يتحمل مسؤولية جودة التنفيذ والتحديث الدقيق لحالة الطلب في النظام.</p></section>
<section id="section-17"><h2>17. خدمات توصيل سوقناا</h2><p>عند استخدام خدمات التوصيل أو المسارات المدارة عبر سوقناا، يلتزم البائع بتسليم الشحنة جاهزة في الموقع والوقت المحددين.</p></section>
<section id="section-18"><h2>18. نموذج التوصيل الهجين</h2><p>تعمل سوقناا بنموذج توصيل هجين يجمع بين التوصيل المدار عبر المنصة/شركائها، والتوصيل المحلي أو بين المحافظات، وخيارات التوصيل المدارة من البائع حسب الفئة والمنطقة.</p></section>
<section id="section-19"><h2>19. رسوم وقواعد التوصيل</h2><p>تُحتسب رسوم التوصيل وفق القواعد المعتمدة والمسارات والمناطق المعرّفة في إعدادات المنصة والوزن/الأبعاد الفعلية التي يدخلها البائع.</p></section>
<section id="section-20"><h2>20. التعامل مع المنتجات الثقيلة والضخمة</h2><p>تتطلب المنتجات الثقيلة والضخمة (مواد البناء، البلاط، الرخام، الأجهزة الكبيرة، الأبواب، المعدات) إدخال أبعاد وأوزان دقيقة، وقد تخضع لنمط شحن خاص أو عرض سعر يدوي وتنسيق مسبق مع المشتري والمنصة.</p></section>
<section id="section-21"><h2>21. التواصل مع العملاء</h2><p>يجب أن يكون التواصل عبر القنوات الرسمية داخل التطبيق وبأسلوب مهني، ويُحظر توجيه العملاء لإتمام معاملات خارج المنصة للتحايل على العمولات أو الحماية.</p></section>
<section id="section-22"><h2>22. الإرجاع والاسترداد</h2><p>يلتزم البائع بالاستجابة لطلبات الإرجاع والاسترداد ضمن المهلة المعتمدة في المنصة (14 يوماً افتراضياً من التسليم ما لم تنص سياسة معتمدة على خلاف ذلك) وتقديم الأدلة المطلوبة عند الاعتراض.</p></section>
<section id="section-23"><h2>23. الإلغاءات وفشل التسليم</h2><p>تؤثر الإلغاءات الصادرة عن البائع أو الناتجة عن نقص المخزون أو تأخر التجهيز على التسويات المالية وتقييم أداء المتجر وقد تنعكس كقيود أو تسويات وفق السياسات الفعلية.</p></section>
<section id="section-24"><h2>24. عمولات البائع ورسوم المنصة</h2><div class="legal-notice"><p>تُحتسب عمولات المنصة وأي ضرائب أو رسوم مطبقة وفق الجداول والإعدادات الرسمية المعتمدة داخل النظام لحساب التاجر أو التصنيف التجاري. لا تفرض هذه الاتفاقية أي نسب جديدة غير مهيأة ومعلنة في إعدادات سوقناا الرسمية.</p></div></section>
<section id="section-25"><h2>25. محفظة البائع</h2><p>تُسجل الأرباح المستحقة، والمبالغ المحتجزة/الاحتياطيات، والخصومات، والتسويات في دفتر أستاذ مالي موثق داخل محفظة البائع.</p></section>
<section id="section-26"><h2>26. الإيداعات والسحوبات</h2><p>تخضع طلبات الإيداع والسحب للحدود الدنيا وإجراءات التحقق والمراجعة المالية المحددة في إعدادات المنصة المعتمدة.</p></section>
<section id="section-27"><h2>27. جدول التسويات ومعالجة المدفوعات</h2><p>تُجرى التسويات المالية والاحتياطيات القابلة للإفراج (بما فيها احتياطي المخاطر الدوري القابل للتكوين في إعدادات المنصة) وفق الفترات المعتمدة وحالة الطلبات المكتملة وعدم وجود نزاعات قائمة.</p></section>
<section id="section-28"><h2>28. الأرصدة السالبة والتسويات المالية</h2><p>قد تنشأ أرصدة مستحقة أو سالبة على البائع نتيجة الاستردادات أو عمولات الدفع عند الاستلام (COD) أو التسويات التصحيحية، ويلتزم البائع بسدادها أو مقاصتها من مستحقاته المستقبلية أو الاحتياطي المتاح.</p></section>
<section id="section-29"><h2>29. شكاوى العملاء والنزاعات</h2><p>تحتفظ سوقناا بحق مراجعة النزاعات والتدخل المحايد وإصدار قرارات مالية موثقة استناداً إلى الأدلة المقدمة من العميل والبائع وسجلات التوصيل.</p></section>
<section id="section-30"><h2>30. أداء البائع والتقييمات</h2><p>تُحتسب مؤشرات أداء المتجر (سرعة الاستجابة، التزام الشحن، معدلات الإلغاء والنزاعات، تقييمات العملاء) وتُستخدم لتحسين الجودة وتحديد مستوى الظهور والأهلية للعروض.</p></section>
<section id="section-31"><h2>31. العروض والحملات التسويقية</h2><p>تخضع مشاركة البائع في الحملات المدفوعة والقسائم وعروض الفلاش لشروط الحملة وموافقات الإدارة المسبقة.</p></section>
<section id="section-32"><h2>32. الاحتيال وإساءة الاستخدام والمخالفات</h2><p>يُحظر التلاعب بالطلبات أو التقييمات أو العمولات أو البيانات المالية أو استخدام حسابات وهمية أو تقديم مستندات مزورة.</p></section>
<section id="section-33"><h2>33. تعليق المتجر وإنهاء التعاقد</h2><p>يجوز لسوقناا تعليق أو إغلاق المتجر عند المخالفات الجسيمة أو عدم تسوية الالتزامات، كما يحق للبائع طلب إغلاق الحساب بشرط استيفاء براءة الذمة المالية وإغلاق الطلبات والنزاعات القائمة.</p></section>
<section id="section-34"><h2>34. سرية بيانات البائع والعملاء</h2><p>يلتزم الطرفان بحماية البيانات السرية، كما يلتزم البائع بعدم استخدام بيانات العملاء إلا لأغراض تنفيذ الطلبات المعتمدة.</p></section>
<section id="section-35"><h2>35. الملكية الفكرية للمنصة</h2><p>جميع الحقوق البرمجية والتصميمية والعلامات التجارية الخاصة بمنصة سوقناا محفوظة للمنصة.</p></section>
<section id="section-36"><h2>36. حدود مسؤولية السوق الإلكتروني</h2><p>تعمل سوقناا كوسيط سوق إلكتروني متعدد البائعين، ولا تضمن مبيعات محددة أو خلو المنصة من الأعطال التقنية المؤقتة، وتُحدّ مسؤوليتها بالحدود المسموح بها قانوناً.</p></section>
<section id="section-37"><h2>37. القوة القاهرة</h2><p>يُعفى الطرفان من المسؤولية عن التأخيرات الناتجة عن ظروف خارجة عن السيطرة المعقولة.</p></section>
<section id="section-38"><h2>38. تعديل الاتفاقية</h2><p>يجوز لسوقناا تحديث هذه الاتفاقية مع عرض الإصدار وتاريخ السريان وطلب الموافقة الصريحة عند التعديلات الجوهرية.</p></section>
<section id="section-39"><h2>39. القانون الحاكم وفض النزاعات</h2><p>تخضع الاتفاقية للأنظمة التجارية المعمول بها في الجمهورية اليمنية وتُحل النزاعات ودياً أولاً ثم أمام المحاكم المختصة.</p></section>
<section id="section-40"><h2>40. معلومات التواصل</h2><p>للتواصل مع إدارة التجار أو الامتثال القانوني، يُرجى استخدام القنوات الرسمية المعتمدة والمدارة مركزياً في إعدادات المنصة.</p></section>`.trim(),
    contentHtmlEn: `
<section id="section-1"><h2>1. Introduction and Acceptance</h2><p>This Merchant Agreement governs the relationship between independent sellers/merchants and <strong>SOUQNAA</strong> when using the Seller App and selling through the multi-vendor marketplace.</p></section>
<section id="section-2"><h2>2. Seller Eligibility</h2><p>Sellers must be at least 18 years old and legally authorized to engage in commerce and sell the listed products.</p></section>
<section id="section-3"><h2>3. Seller Registration</h2><p>Sellers must provide accurate, complete personal and business registration details and promptly update any changes.</p></section>
<section id="section-4"><h2>4. Identity and Business Verification</h2><p>Sellers undergo identity and business document verification (such as ID documents, verification selfie, and store/license records). Rejected items include feedback and may be resubmitted.</p></section>
<section id="section-5"><h2>5. Store Approval and Activation</h2><p>Full store activation is granted only after completing verification and receiving platform approval.</p></section>
<section id="section-6"><h2>6. Seller Account Security</h2><p>Sellers are solely responsible for securing account credentials and OTP codes and for all actions taken through their account.</p></section>
<section id="section-7"><h2>7. Store Information Accuracy</h2><p>Store profile data, operating status, temporary closure reasons, and contact details must accurately reflect actual business operations.</p></section>
<section id="section-8"><h2>8. Product Listing Requirements</h2><p>Sellers must submit truthful, accurate titles, specifications, selling units, dimensions, and weights for every product.</p></section>
<section id="section-9"><h2>9. Product Pricing and Availability</h2><p>Sellers are responsible for maintaining accurate prices, currency, discounts, and live stock availability.</p></section>
<section id="section-10"><h2>10. Inventory Management</h2><p>Inventory levels must be kept up to date to minimize stockout cancellations and order rejections.</p></section>
<section id="section-11"><h2>11. Product Images and Intellectual Property</h2><p>Sellers represent that uploaded images, brand names, and descriptions do not infringe any third-party intellectual property rights.</p></section>
<section id="section-12"><h2>12. Prohibited and Restricted Products</h2><p>Counterfeit, illegal, expired, unsafe, or prohibited items are strictly banned and subject to immediate removal and enforcement action.</p></section>
<section id="section-13"><h2>13. Order Acceptance and Fulfillment</h2><p>Sellers must promptly accept, prepare, and fulfill confirmed orders without unjustified rejections.</p></section>
<section id="section-14"><h2>14. Seller Processing Time</h2><p>Timely preparation and dispatch directly impact store performance scores and marketplace visibility.</p></section>
<section id="section-15"><h2>15. Order Preparation and Packaging</h2><p>Products must be securely packaged to prevent transit damage and labeled accurately for delivery.</p></section>
<section id="section-16"><h2>16. Seller Delivery Responsibilities</h2><p>Where a seller handles direct delivery or courier handover, the seller is responsible for accurate status updates and timely fulfillment.</p></section>
<section id="section-17"><h2>17. SOUQNAA Delivery Services</h2><p>When using SOUQNAA-managed delivery or partner routes, sellers must hand over ready packages at the scheduled pickup time and location.</p></section>
<section id="section-18"><h2>18. Hybrid Delivery Model</h2><p>SOUQNAA operates a hybrid delivery model combining platform/partner couriers, inter-governorate routes, and seller-managed fulfillment depending on cargo class and region.</p></section>
<section id="section-19"><h2>19. Delivery Fees and Delivery Rules</h2><p>Delivery fees follow configured platform zones, routes, and weight/dimension rules derived from seller-entered product specs.</p></section>
<section id="section-20"><h2>20. Heavy and Bulky Product Handling</h2><p>Heavy/bulky cargo (tiles, marble, large appliances, doors, machinery, solar equipment, construction materials) requires accurate weight/dimension specs and may trigger specialized transport or manual quotes.</p></section>
<section id="section-21"><h2>21. Customer Communication</h2><p>Sellers must communicate professionally through approved in-app channels and must not divert buyers off-platform to evade fees or buyer protection.</p></section>
<section id="section-22"><h2>22. Returns and Refunds</h2><p>Sellers must respond to return/refund requests submitted under the platform’s configured window (default 14 days from delivery unless another policy applies) and provide evidence if disputing a claim.</p></section>
<section id="section-23"><h2>23. Cancellations and Failed Deliveries</h2><p>Seller-fault cancellations, stockouts, and fulfillment failures may impact balances, performance scores, and marketplace privileges.</p></section>
<section id="section-24"><h2>24. Seller Commission and Platform Fees</h2><div class="legal-notice"><p>Commissions, taxes, and applicable fees are governed solely by the official rates configured inside the SOUQNAA admin system for the seller/category. This agreement does not introduce any new unconfigured commission percentages or fees.</p></div></section>
<section id="section-25"><h2>25. Seller Wallet</h2><p>Earnings, rolling reserves, deductions, adjustments, and payouts are tracked in an auditable seller ledger.</p></section>
<section id="section-26"><h2>26. Deposits and Withdrawals</h2><p>Deposits and withdrawals follow configured platform limits, verification checks, and financial approval workflows.</p></section>
<section id="section-27"><h2>27. Settlement Schedule and Payment Processing</h2><p>Settlements and risk-based reserve releases (including configured holding periods) execute based on completed order eligibility and absence of unresolved disputes.</p></section>
<section id="section-28"><h2>28. Negative Balances and Financial Adjustments</h2><p>Refunds, COD commissions, or audit adjustments may create outstanding or negative balances that sellers must settle or have offset against future payouts/reserves.</p></section>
<section id="section-29"><h2>29. Customer Complaints and Disputes</h2><p>SOUQNAA mediates unresolved disputes neutrally based on evidence provided by customers, sellers, and delivery records.</p></section>
<section id="section-30"><h2>30. Seller Performance and Ratings</h2><p>Store ratings, fulfillment reliability, response speed, and dispute metrics feed the platform’s Seller Performance Score.</p></section>
<section id="section-31"><h2>31. Promotions and Campaign Participation</h2><p>Participation in paid campaigns, vouchers, and flash sales is subject to campaign terms and admin approval.</p></section>
<section id="section-32"><h2>32. Fraud, Abuse and Policy Violations</h2><p>Order manipulation, fake reviews, forged verification documents, and financial abuse are strictly prohibited.</p></section>
<section id="section-33"><h2>33. Store Suspension and Termination</h2><p>SOUQNAA may suspend or terminate stores for serious violations or unsettled obligations. Sellers may request voluntary closure subject to financial clearance and resolution of pending orders/disputes.</p></section>
<section id="section-34"><h2>34. Seller Data Confidentiality</h2><p>Both parties protect confidential business information. Sellers may use customer data solely to fulfill legitimate orders.</p></section>
<section id="section-35"><h2>35. Platform Intellectual Property</h2><p>All SOUQNAA software, trademarks, and interface designs remain the exclusive property of SOUQNAA.</p></section>
<section id="section-36"><h2>36. Marketplace Limitations and Liability</h2><p>SOUQNAA operates a multi-vendor marketplace without guaranteeing specific sales volume. Liability is limited to the maximum extent permitted by law.</p></section>
<section id="section-37"><h2>37. Force Majeure</h2><p>Neither party is liable for delays caused by events beyond reasonable control.</p></section>
<section id="section-38"><h2>38. Changes to the Agreement</h2><p>SOUQNAA may update this agreement with a new version and effective date, requiring explicit acceptance for material updates where appropriate.</p></section>
<section id="section-39"><h2>39. Governing Law and Dispute Resolution</h2><p>This agreement is governed by the commercial laws of the Republic of Yemen. Disputes are handled amicably first and otherwise before competent courts.</p></section>
<section id="section-40"><h2>40. Contact Information</h2><p>For seller compliance or support inquiries, use the verified official contact channels centrally configured in the Legal &amp; Compliance Center.</p></section>`.trim(),
  },
];

export function getDefaultLegalDocument(
  audience: LegalAudience,
  type: LegalDocumentType
): DefaultLegalDocumentSpec | undefined {
  return DEFAULT_LEGAL_DOCUMENTS.find((d) => d.audience === audience && d.type === type);
}
