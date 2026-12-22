// Appraisal criteria per department (shared by the server and the browser).
// Each department set: 7–9 criteria, weights total 100, scored 1–5 (points = weight × score / 5). The Accor set is scored 1–4 stars.

const ATT = { id: "attendance", ar: "الحضور والانضباط والالتزام بالمواعيد", en: "Attendance & punctuality", w: 10 };
const GROOM = (w = 10) => ({ id: "grooming", ar: "المظهر الشخصي والالتزام بالزي الرسمي", en: "Grooming & uniform standards", w });

// Accor «Probationary Check Point Discussion — Future Leaders» (IMEA): 7 competencies rated 1–4 stars,
// with the reference guide's indicative behaviours. Each counts equally (points = stars / 4).
export const ACCOR_GROUPS = {
  myself: ["قيادة نفسي", "Leading myself"], others: ["قيادة الآخرين", "Leading others"], business: ["قيادة الأعمال", "Leading the business"],
  job: ["المعايير الفنية للوظيفة", "Job-specific criteria"],
};
export const STARS = [null,
  ["لم تُلاحظ السلوكيات المطلوبة للكفاءة", "Required competency behaviours not observed", "غير ملاحظة"],
  ["لوحظت بعض سلوكيات الكفاءة، يحتاج مزيدًا من التطوير", "Some behaviours of the competency observed, needs further development", "يحتاج تطوير"],
  ["يُظهر الكفاءة المطلوبة للوظيفة", "Demonstrates required competency for the role", "مطابق للمطلوب"],
  ["يُظهر الكفاءة بمستوى أعلى من المطلوب", "Demonstrates competency above the required level", "أعلى من المطلوب"],
];
export const REFLECT = [
  ["فكّر خلال الأشهر القليلة الماضية:", "Reflect over the past few months:"],
  ["ما الذي حدث بشكل جيد؟ وما الذي كان يمكن أن يحدث بشكل مختلف؟", "What went well? What could have gone differently?"],
  ["ما السلوكيات التي ظهرت؟", "Which behaviour(s) were illustrated?"],
  ["ماذا كانت النتائج؟", "What were the outcomes?"],
];
const AC = (id, group, ar, en, d_ar, d_en, b_ar, b_en) => ({ id, group, ar, en, w: 1, max: 4, d_ar, d_en, b_ar, b_en });
const ACCOR = {
  ar: "قادة المستقبل — أكور", en: "Accor Future Leaders", accor: true,
  criteria: [
    AC("proactivity", "myself", "الاستباقية والمبادرة", "Proactivity and initiative",
      "منفتح ويهتم ببيئته لتوقع الاحتياجات والتوقعات.", "As a Heartist, is open and pays attention to his/her environment to anticipate needs and expectations.",
      ["يطرح أسئلة لتحديد التوقعات وتوضيح احتياجات ضيوفنا وفرقنا", "يركز على الحلول ويشارك أفكاره، ويحدد المشكلة الأساسية بسرعة", "يعرف كيف يتعامل مع المشكلات ويتواصل بشأنها"],
      ["Asks questions to identify expectations and clarifies needs of our Guests and teams", "Is solution focused and shares own ideas. Quickly identifies the core problem", "Knows how to deal with and communicate on issues"]),
    AC("positive_mindset", "myself", "العقلية الإيجابية", "Positive mindset",
      "تعال كما أنت. يُثري نفسه بفهم الاختلافات، ويتقبل الأفكار والمفاهيم ووجهات النظر الجديدة.", "Come as you are. Enriches himself/herself through understanding differences. Is receptive to new ideas, perceptions and points of view.",
      ["فضولي، يطرح الأسئلة لتحقيق أفضل النتائج، ومنفتح على التغيير", "يُظهر رغبة في تعلم مهارات ومعارف جديدة ويطبقها", "يحترم الثقافات المتنوعة والتفضيلات الفردية، إيجابي ومتماسك ومتسامح في المواقف الصعبة"],
      ["Curious, asks questions to achieve the best possible outcomes, is open to change", "Demonstrates a desire to learn new skills, knowledge and puts them into practice", "Celebrates and is inclusive of diverse cultures and individual preferences. Is positive, composed and tolerant across a wide range of challenging situations"]),
    AC("self_confidence", "myself", "الثقة بالنفس", "Self confidence",
      "يعمل بهدف ويُظهر الثقة بالنفس لبناء علاقة إيجابية مع الضيوف والزملاء، ويجسد قيم أكور.", "Works with purpose and demonstrates self-confidence to establish a positive relationship with Guests and colleagues, embodies the Accor values.",
      ["يطلب الملاحظات على سلوكه وأدائه بانتظام ليتحسن", "يعبّر بثقة وحرية عن وجهات نظره وأفكاره", "إيجابي ومبادر في كل المواقف، يتواضع ويتعلم من أخطائه"],
      ["Regularly seeks feedback about his/her behaviour and performance in order to improve", "Feels free to confidently express own perspectives and ideas", "Has a positive and proactive approach in all situations, aligns own actions to the values of Accor. Demonstrates humility, is able to learn from mistakes"]),
    AC("communication", "others", "التواصل", "Communication",
      "يبني العلاقات ويؤسس علاقة صادقة مع الآخرين.", "Builds connections and establishes an authentic relationship with others.",
      ["يتواصل دائمًا بأسلوب Heartist", "ينقل المعلومات المهمة باستمرار ويتأكد من فهمها", "يُظهر الاحترام في كل تواصله، مع الوعي الثقافي"],
      ["Always communicates in a Heartist way", "Communicates relevant information frequently and ensures understanding", "Demonstrates respect in all communications, including cultural awareness"]),
    AC("team_player", "others", "العمل ضمن الفريق", "Team player",
      "يعمل بتعاون وشمولية مع أعضاء الفريق لبناء علاقة ثقة واحترام متبادل، ويدعم زملاءه بانفتاح.", "Works collaboratively and inclusively with team members to develop a mutual relationship of trust and respect. Always supports colleagues openly in the working environment.",
      ["يعمل بروح الفريق ويبني العلاقات داخله", "مستعد دائمًا لمساعدة الآخرين، ويبادر بالمساعدة دون أن يُطلب منه", "يقدم ملاحظات إيجابية وبنّاءة", "يتحمل مسؤولية أخطائه ويعمل مع الآخرين لتصحيحها، ويهتم بصحته وسلامته وسلامة الآخرين"],
      ["Is a team player, works well with others and builds relationships in the team", "Is always willing to help others. Offers help spontaneously, without being asked first", "Provides positive and constructive feedback", "Takes ownership for mistakes when they occur, and works with others to rectify. Is proactive in caring for own health and safety and that of others in the workplace"]),
    AC("business_awareness", "business", "الوعي بالأعمال", "Business awareness",
      "يبحث عن فرص لزيادة إيرادات العمل ورفع الإنتاجية و/أو تقليل الهدر والمصاريف.", "Seeks opportunities to grow the revenue of the business, increasing productivity and/or minimizing loss or expenses.",
      ["يقترح أفكارًا وحلولًا مبتكرة لتحسين الأداء و/أو تجربة الضيف", "يعي بيئة عمله والمنافسين والسوق", "يفخر بإنجازاته ويقدّر جهود الآخرين", "يهتم بالفندق والأقسام الأخرى"],
      ["Suggests innovative ideas and solutions to improve business performance, and/or positively impacts Guest experience", "Is aware of his/her working environment and those of the competition and market", "Is proud of own achievements and recognises the efforts of others", "Takes an active interest in the hotel/business unit and other departments"]),
    AC("guest_focus", "business", "التركيز على الضيف", "Guest focus",
      "يضع الضيف في قلب كل ما يقوم به، ويجعل احتياجاته محور أداء مسؤولياته وحل المشكلات.", "Places the Guests at the heart of everything they do, making their needs a primary focus in fulfilling their job responsibilities and resolving issues.",
      ["يتفاعل بمبادرة ويصنع ذكريات دافئة طوال رحلة الضيف", "يشجع الضيوف على التفاعل مع الفندق وعلامات أكور عبر التواصل الاجتماعي وأدوات التقييم", "يروّج للمنتجات والخدمات لتلبية احتياجات الضيف، ولبرامج الولاء ومزاياها", "يجسد ثقافة Heartist وثقافة خدمة العلامة"],
      ["Proactively engages and creates heartwarming memories throughout the Guest journey", "Encourages Guests to proactively engage with hotel/Accor brands through social media and feedback tools", "Promotes products and Guest services to meet the needs of the Guest, and ALL loyalty programmes and benefits", "Embodies Heartist and brand service culture"]),
  ],
};
// New appraisals use the Accor form unless HR picks a department set.
export const DEFAULT_SET = "accor";
export const isAccor = (criteria) => Array.isArray(criteria) && criteria.length > 0 && criteria.every((c) => c.max === 4 && c.group);

export const CRITERIA_SETS = {
  accor: ACCOR,
  kitchen: {
    ar: "المطبخ", en: "Kitchen",
    criteria: [
      { id: "food_quality", ar: "جودة الطعام وثبات المذاق وطريقة التقديم", en: "Food quality, taste consistency & presentation", w: 15 },
      { id: "recipes", ar: "الالتزام بالوصفات القياسية وأحجام الحصص", en: "Standard recipes & portion control", w: 10 },
      { id: "haccp", ar: "سلامة الغذاء وتطبيق نظام HACCP", en: "Food safety & HACCP compliance", w: 15 },
      { id: "kitchen_hygiene", ar: "نظافة المطبخ وتنظيم منطقة العمل", en: "Kitchen hygiene & station organisation", w: 10 },
      { id: "mise_en_place", ar: "التحضير المسبق وسرعة تجهيز الطلبات", en: "Mise en place & ticket times", w: 10 },
      { id: "cost_waste", ar: "التحكم في التكاليف وتقليل الهدر", en: "Cost control & waste reduction", w: 10 },
      { id: "personal_hygiene", ar: "النظافة الشخصية والزي والشهادة الصحية", en: "Personal hygiene, uniform & health card", w: 10 },
      { id: "teamwork", ar: "التعاون مع فريق الخدمة والعمل الجماعي", en: "Teamwork with the service team", w: 10 },
      ATT,
    ],
  },
  stewarding: {
    ar: "الستيوارد", en: "Stewarding",
    criteria: [
      { id: "utensils", ar: "نظافة الأواني والمعدات وفق المعايير", en: "Cleanliness of utensils & equipment", w: 20 },
      { id: "chemicals", ar: "الاستخدام الآمن للمواد الكيميائية وآلات الغسيل", en: "Safe use of chemicals & dish machines", w: 15 },
      { id: "area_hygiene", ar: "نظافة مناطق العمل والتخلص من النفايات", en: "Area hygiene & waste disposal", w: 15 },
      { id: "breakage", ar: "العناية بالمعدات والحد من الكسر والفقد", en: "Equipment care & breakage control", w: 10 },
      { id: "peak_speed", ar: "سرعة الإنجاز في أوقات الذروة", en: "Speed during peak service", w: 10 },
      { id: "personal_hygiene", ar: "النظافة الشخصية والزي والشهادة الصحية", en: "Personal hygiene, uniform & health card", w: 10 },
      { id: "teamwork", ar: "التعاون مع المطبخ وفريق الخدمة", en: "Teamwork with kitchen & service", w: 10 },
      ATT,
    ],
  },
  fb_service: {
    ar: "الأغذية والمشروبات", en: "Food & Beverage service",
    criteria: [
      { id: "welcome", ar: "استقبال الضيف وجودة الخدمة", en: "Guest welcome & service quality", w: 15 },
      { id: "menu", ar: "المعرفة بقائمة الطعام والمشروبات والبيع الإضافي", en: "Menu knowledge & upselling", w: 10 },
      { id: "speed", ar: "سرعة الخدمة ودقة الطلبات", en: "Service speed & order accuracy", w: 15 },
      { id: "setup", ar: "تجهيز المطعم وترتيبه وفق المعايير", en: "Outlet set-up & standards", w: 10 },
      { id: "food_safety", ar: "سلامة الغذاء والنظافة", en: "Food safety & hygiene", w: 10 },
      { id: "complaints", ar: "التعامل مع ملاحظات الضيوف وشكاواهم", en: "Handling guest feedback & complaints", w: 10 },
      GROOM(),
      { id: "teamwork", ar: "التعاون مع المطبخ والعمل الجماعي", en: "Teamwork with the kitchen", w: 10 },
      ATT,
    ],
  },
  front_office: {
    ar: "المكتب الأمامي", en: "Front Office",
    criteria: [
      { id: "welcome", ar: "الترحيب بالضيوف والانطباع الأول", en: "Guest welcome & first impression", w: 15 },
      { id: "check_in_out", ar: "دقة وسرعة إجراءات الوصول والمغادرة", en: "Check-in / check-out accuracy & speed", w: 15 },
      { id: "pms", ar: "إتقان نظام إدارة الفندق", en: "Hotel system (PMS) proficiency", w: 10 },
      { id: "requests", ar: "التعامل مع طلبات الضيوف وشكاواهم", en: "Handling guest requests & complaints", w: 15 },
      { id: "upselling", ar: "البيع الإضافي وترقية الغرف", en: "Upselling & room upgrades", w: 10 },
      { id: "knowledge", ar: "المعرفة بخدمات الفندق ومعالم المدينة المنورة", en: "Knowledge of hotel services & Madinah", w: 10 },
      { id: "cash", ar: "الدقة في المعاملات المالية والصندوق", en: "Cash & payment accuracy", w: 10 },
      GROOM(5),
      ATT,
    ],
  },
  reservations: {
    ar: "الحجوزات", en: "Reservations",
    criteria: [
      { id: "accuracy", ar: "دقة إدخال الحجوزات وتفاصيلها", en: "Booking accuracy", w: 20 },
      { id: "response", ar: "سرعة الرد على الاستفسارات والطلبات", en: "Response time to enquiries", w: 15 },
      { id: "revenue", ar: "مهارات البيع وتعظيم الإيرادات", en: "Sales skills & revenue optimisation", w: 15 },
      { id: "systems", ar: "إتقان أنظمة الحجز وقنوات البيع", en: "Reservation systems & channels", w: 15 },
      { id: "communication", ar: "التواصل الاحترافي مع الضيوف والجهات", en: "Professional communication", w: 15 },
      { id: "coordination", ar: "التنسيق مع الاستقبال والمبيعات", en: "Coordination with front office & sales", w: 10 },
      ATT,
    ],
  },
  housekeeping: {
    ar: "التدبير الفندقي والمغسلة", en: "Housekeeping & Laundry",
    criteria: [
      { id: "cleaning", ar: "جودة تنظيف الغرف والمرافق وفق المعايير", en: "Room & area cleaning to standard", w: 20 },
      { id: "productivity", ar: "الإنتاجية وإنجاز الغرف المخصصة في الوردية", en: "Productivity — rooms per shift", w: 15 },
      { id: "inspection", ar: "الدقة في التفاصيل ونتائج التفتيش", en: "Attention to detail & inspection results", w: 15 },
      { id: "honesty", ar: "الأمانة والتعامل مع المفقودات", en: "Honesty & lost-and-found handling", w: 10 },
      { id: "privacy", ar: "احترام خصوصية الضيف واللباقة", en: "Guest privacy & courtesy", w: 10 },
      { id: "chemicals", ar: "الاستخدام الآمن للمواد والمعدات والبياضات", en: "Safe use of chemicals, equipment & linen", w: 10 },
      { id: "grooming", ar: "المظهر والنظافة الشخصية", en: "Grooming & personal hygiene", w: 10 },
      ATT,
    ],
  },
  engineering: {
    ar: "الصيانة", en: "Engineering",
    criteria: [
      { id: "technical", ar: "الكفاءة الفنية وجودة الإصلاح", en: "Technical skill & repair quality", w: 20 },
      { id: "response", ar: "سرعة الاستجابة لطلبات الصيانة", en: "Response time to work orders", w: 15 },
      { id: "preventive", ar: "تنفيذ الصيانة الوقائية وفق الجدول", en: "Preventive maintenance on schedule", w: 15 },
      { id: "safety", ar: "الالتزام بإجراءات السلامة ومعدات الحماية", en: "Safety procedures & PPE", w: 15 },
      { id: "guest_areas", ar: "العمل دون إزعاج الضيوف وترك الموقع نظيفًا", en: "No guest disturbance & tidy work area", w: 10 },
      { id: "energy", ar: "ترشيد الطاقة والتكاليف", en: "Energy & cost awareness", w: 5 },
      { id: "tools", ar: "العناية بالأدوات وتوثيق الأعمال", en: "Tools care & job documentation", w: 10 },
      ATT,
    ],
  },
  // Engineering job forms (one manager for the department); technicians keep «engineering» above. Equal weights.
  hse: {
    ar: "السلامة والصحة المهنية", en: "HSE",
    criteria: [
      { id: "inspections", ar: "الجولات التفتيشية وتقييم المخاطر", en: "Inspections & risk assessment", w: 12.5 },
      { id: "fire_readiness", ar: "جاهزية معدات الإطفاء والإنذار", en: "Fire fighting & alarm readiness", w: 12.5 },
      { id: "emergency", ar: "الاستجابة للطوارئ وتمارين الإخلاء", en: "Emergency response & evacuation drills", w: 12.5 },
      { id: "ptw", ar: "تصاريح العمل وسلامة المقاولين", en: "Permit to work & contractor safety", w: 12.5 },
      { id: "incidents", ar: "التحقيق في الحوادث والإبلاغ", en: "Incident investigation & reporting", w: 12.5 },
      { id: "awareness", ar: "التوعية والتدريب", en: "Safety awareness & training", w: 12.5 },
      { id: "compliance", ar: "التوثيق والامتثال", en: "Documentation & compliance", w: 12.5 },
      { ...ATT, w: 12.5 },
    ],
  },
  shift_engineer: {
    ar: "مهندس الوردية", en: "Shift Engineer",
    criteria: [
      { id: "systems", ar: "تشغيل ومراقبة الأنظمة الرئيسية", en: "Operation & monitoring of main systems", w: 12.5 },
      { id: "breakdown", ar: "الاستجابة للأعطال والطوارئ", en: "Breakdown & emergency response", w: 12.5 },
      { id: "preventive", ar: "تنفيذ الصيانة الوقائية وفق الجدول", en: "Preventive maintenance on schedule", w: 12.5 },
      { id: "safety", ar: "الالتزام بإجراءات السلامة وتصاريح العمل", en: "Safety procedures, PTW & LOTO", w: 12.5 },
      { id: "shift_log", ar: "سجل الوردية والتسليم والتسلم", en: "Shift log & handover", w: 12.5 },
      { id: "energy", ar: "ترشيد الطاقة والمياه", en: "Energy & water saving", w: 12.5 },
      { id: "work_orders", ar: "متابعة البلاغات وأعمال المقاولين", en: "Work orders & contractor follow-up", w: 12.5 },
      { ...ATT, w: 12.5 },
    ],
  },
  maint_supervisor: {
    ar: "مشرف الصيانة", en: "Maintenance Supervisor",
    criteria: [
      { id: "work_quality", ar: "الإشراف على جودة الأعمال الفنية", en: "Supervision of work quality", w: 12.5 },
      { id: "dispatch", ar: "توزيع البلاغات ومتابعة إغلاقها", en: "Work order dispatch & closure", w: 12.5 },
      { id: "pm_followup", ar: "متابعة تنفيذ خطة الصيانة الوقائية", en: "Preventive maintenance follow-up", w: 12.5 },
      { id: "team_safety", ar: "تطبيق السلامة على الفريق وتصاريح العمل", en: "Team safety & permit to work", w: 12.5 },
      { id: "areas_quality", ar: "جودة الغرف والمناطق العامة", en: "Rooms & public areas quality", w: 12.5 },
      { id: "energy", ar: "ترشيد الطاقة والتكاليف", en: "Energy & cost awareness", w: 12.5 },
      { id: "spares", ar: "إدارة قطع الغيار وتوثيق الأعمال", en: "Spare parts & job documentation", w: 12.5 },
      { ...ATT, w: 12.5 },
    ],
  },
  security: {
    ar: "الأمن والسلامة", en: "Security & Safety",
    criteria: [
      { id: "patrols", ar: "اليقظة والالتزام بجولات التفتيش", en: "Vigilance & patrols", w: 20 },
      { id: "emergency", ar: "الاستجابة للطوارئ والسلامة من الحريق", en: "Emergency & fire response", w: 20 },
      { id: "access", ar: "ضبط الدخول وحماية الضيوف وممتلكاتهم", en: "Access control & guest protection", w: 15 },
      { id: "reports", ar: "دقة التقارير والسجلات", en: "Incident reports & logs", w: 10 },
      { id: "courtesy", ar: "حسن التعامل واللباقة مع الضيوف", en: "Courtesy with guests", w: 10 },
      { id: "integrity", ar: "السرية والأمانة", en: "Confidentiality & integrity", w: 10 },
      GROOM(5),
      ATT,
    ],
  },
  sales: {
    ar: "المبيعات والتسويق", en: "Sales & Marketing",
    criteria: [
      { id: "targets", ar: "تحقيق الأهداف البيعية", en: "Sales targets achievement", w: 25 },
      { id: "accounts", ar: "بناء العلاقات مع العملاء والشركات", en: "Client relationships & accounts", w: 15 },
      { id: "market", ar: "المعرفة بالسوق والمنافسين", en: "Market & competitor knowledge", w: 10 },
      { id: "proposals", ar: "جودة العروض والتواصل", en: "Proposals & communication quality", w: 15 },
      { id: "coordination", ar: "التنسيق مع الإيرادات والحجوزات", en: "Coordination with revenue & reservations", w: 10 },
      { id: "representation", ar: "تمثيل الفندق في الفعاليات والزيارات", en: "Representing the hotel", w: 10 },
      { id: "reporting", ar: "التقارير والمتابعة", en: "Reporting & follow-up", w: 5 },
      ATT,
    ],
  },
  finance: {
    ar: "المالية والمشتريات", en: "Finance & Purchasing",
    criteria: [
      { id: "accuracy", ar: "دقة العمل المالي والمحاسبي", en: "Accuracy of financial work", w: 20 },
      { id: "timeliness", ar: "الالتزام بالمواعيد والإقفال الشهري", en: "Timeliness & month-end close", w: 15 },
      { id: "controls", ar: "الالتزام بالضوابط والسياسات المالية", en: "Financial controls & policies", w: 15 },
      { id: "purchasing", ar: "إدارة الموردين والمشتريات وخفض التكاليف", en: "Suppliers, purchasing & savings", w: 15 },
      { id: "systems", ar: "إتقان الأنظمة وإعداد التقارير", en: "Systems & reporting", w: 10 },
      { id: "confidentiality", ar: "السرية والأمانة", en: "Confidentiality & integrity", w: 10 },
      { id: "internal", ar: "خدمة الأقسام الداخلية", en: "Internal customer service", w: 5 },
      ATT,
    ],
  },
  hr: {
    ar: "الموارد البشرية", en: "Human Resources",
    criteria: [
      { id: "processes", ar: "دقة إجراءات الموظفين والمنصات الحكومية (قوى، مقيم، التأمينات)", en: "HR processes & government platforms (Qiwa, Muqeem, GOSI)", w: 20 },
      { id: "compliance", ar: "الالتزام بنظام العمل وسياسات الفندق", en: "Labour law & policy compliance", w: 15 },
      { id: "followup", ar: "الالتزام بالمواعيد ومتابعة الوثائق والعقود", en: "Timeliness & document follow-up", w: 15 },
      { id: "service", ar: "خدمة الموظفين والتواصل معهم", en: "Employee service & communication", w: 15 },
      { id: "confidentiality", ar: "السرية وحماية البيانات", en: "Confidentiality & data protection", w: 15 },
      { id: "recruitment", ar: "التوظيف ودعم التوطين", en: "Recruitment & Saudization", w: 10 },
      ATT,
    ],
  },
  it: {
    ar: "تقنية المعلومات", en: "Information Technology",
    criteria: [
      { id: "uptime", ar: "استقرار الأنظمة والشبكات", en: "System & network stability", w: 20 },
      { id: "support", ar: "سرعة الاستجابة للدعم الفني", en: "Support response time", w: 20 },
      { id: "security", ar: "أمن المعلومات وحماية البيانات", en: "Information security", w: 15 },
      { id: "guest_systems", ar: "دعم أنظمة الضيوف (الإنترنت، التلفاز، الأقفال)", en: "Guest systems (Wi-Fi, TV, door locks)", w: 15 },
      { id: "documentation", ar: "التوثيق والصيانة الوقائية", en: "Documentation & preventive maintenance", w: 10 },
      { id: "training", ar: "خدمة الأقسام وتدريب المستخدمين", en: "Internal service & user training", w: 10 },
      ATT,
    ],
  },
  leadership: {
    ar: "الإدارة العليا", en: "Senior Management",
    criteria: [
      { id: "results", ar: "تحقيق الأهداف التشغيلية والمالية", en: "Operational & financial results", w: 20 },
      { id: "guest_satisfaction", ar: "رضا الضيوف وجودة الخدمة", en: "Guest satisfaction & service quality", w: 20 },
      { id: "leadership", ar: "قيادة الفريق وتطويره", en: "Leadership & team development", w: 15 },
      { id: "decisions", ar: "اتخاذ القرار وحل المشكلات", en: "Decision making & problem solving", w: 15 },
      { id: "standards", ar: "الالتزام بمعايير العلامة والأنظمة", en: "Brand standards & compliance", w: 10 },
      { id: "saudization", ar: "التوطين وتطوير الكفاءات الوطنية", en: "Saudization & national talent", w: 10 },
      { id: "communication", ar: "التواصل والتنسيق بين الأقسام", en: "Cross-department communication", w: 10 },
    ],
  },
  general: {
    ar: "عام", en: "General",
    criteria: [
      { id: "quality", ar: "جودة العمل ودقته", en: "Quality & accuracy of work", w: 15 },
      { id: "guest", ar: "خدمة الضيوف والعناية بهم", en: "Guest service & care", w: 15 },
      { id: "productivity", ar: "الإنتاجية وإنجاز المهام في وقتها", en: "Productivity & timely completion", w: 15 },
      { id: "procedures", ar: "الالتزام بسياسات الفندق ومعايير الصحة والسلامة", en: "Hotel policies, health & safety", w: 15 },
      { id: "teamwork", ar: "العمل الجماعي والتعاون بين الأقسام", en: "Teamwork & cooperation", w: 10 },
      { id: "initiative", ar: "المبادرة وحل المشكلات", en: "Initiative & problem solving", w: 10 },
      GROOM(),
      ATT,
    ],
  },
};

const norm = (s) => String(s || "").toLowerCase().replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").trim();

// Engineering job forms by title: HSE (and safety titles here, e.g. «Safety Agent / Supervisor»), then supervisors,
// then engineers (not the chief); null = technician form.
const HSE_WORDS = ["hse", "health & safety", "health and safety", "occupational", "صحة وسلامة", "سلامة وصحة", "السلامة والصحة", "الصحة والسلامة"];
function engRole(j, has) {
  if (has(j, ...HSE_WORDS) || has(j, "safety", "سلامه")) return "hse";
  if (has(j, "supervisor", "مشرف", "assistant chief")) return "maint_supervisor";
  if (has(j, "engineer", "مهندس") && !has(j, "chief", "director", "رئيس", "مدير")) return "shift_engineer";
  return null;
}

// HSE titles first (any department), then department, then job-title keywords; "general" when nothing fits.
export function setFor(department, jobTitle) {
  const d = norm(department), j = norm(jobTitle);
  const has = (s, ...words) => words.some((w) => s.includes(norm(w)));
  if (has(j, ...HSE_WORDS)) return "hse";
  if (has(d, "ستيوارد", "steward")) return "stewarding";
  if (has(d, "مطبخ", "kitchen", "pastry", "حلويات") || d === "kit") return "kitchen";
  if (has(d, "اغذيه", "مشروبات", "f&b", "food", "restaurant", "مطعم")) return has(j, "chef", "cook", "commis", "طاهي", "طباخ") ? "kitchen" : "fb_service";
  if (has(d, "حجوزات", "reservation")) return "reservations";
  if (has(d, "مكتب الامامي", "استقبال", "front office", "concierge") || d === "fo") return "front_office";
  if (has(d, "تدبير", "housekeeping", "مغسله", "laundry") || d === "hk") return "housekeeping";
  if (has(d, "صيانه", "engineering", "maintenance") || d === "pom" || d === "eng") return engRole(j, has) || "engineering";
  if (has(d, "امن", "سلامه", "security")) return "security";
  if (has(d, "مبيعات", "تسويق", "sales", "marketing", "revenue")) return "sales";
  if (has(d, "ماليه", "مشتريات", "finance", "account", "purchas")) return "finance";
  if (has(d, "موارد", "بشري", "human resources") || d === "hr") return "hr";
  if (has(d, "تقنيه", "information technology") || d === "it") return "it";
  if (has(d, "اداره العليا", "management", "executive")) return "leadership";
  if (has(j, "chef", "cook", "commis", "طاهي", "طباخ")) return "kitchen";
  if (has(j, "steward")) return "stewarding";
  if (has(j, "waiter", "host", "barista", "نادل")) return "fb_service";
  if (has(j, "room", "housekeep", "laundry", "عامل نظافه")) return "housekeeping";
  if (has(j, "technician", "electric", "plumb", "painter", "hvac", "فني")) return "engineering";
  if (has(j, "guest service", "receptionist", "bell", "concierge")) return "front_office";
  return "general";
}

export const totalWeight = (criteria) => criteria.reduce((s, c) => s + c.w, 0);

// «Accor + department» forms: the 7 Accor competencies (50%) followed by the department's own job criteria (50%),
// all rated 1–4 stars. Departments without guest contact get «Internal customer focus» instead of «Guest focus».
const INTERNAL_FOCUS = AC("internal_focus", "business", "التركيز على العميل الداخلي", "Internal customer focus",
  "يضع زملاءه والأقسام التي يخدمها في قلب عمله، ويجعل احتياجاتهم محور أداء مسؤولياته وحل المشكلات، لأن خدمتهم تنعكس على تجربة الضيف.",
  "Places colleagues and the departments they serve at the heart of their work, making their needs a primary focus in fulfilling responsibilities and resolving issues — because it shapes the Guest experience.",
  ["يستجيب لطلبات الأقسام الأخرى بسرعة ويتابعها حتى تُنجز", "يلتزم بالجودة والمواعيد المتفق عليها في عمله للآخرين", "يتواصل بوضوح عن حالة الطلبات والمشكلات ويقترح حلولًا", "يفهم كيف يؤثر عمله على تجربة الضيف ويتصرف على هذا الأساس"],
  ["Responds quickly to requests from other departments and follows them through to completion", "Delivers the agreed quality and timelines in the work they do for others", "Communicates clearly on request status and issues, and proposes solutions", "Understands how their work affects the Guest experience and acts accordingly"]);
export const BACK_OF_HOUSE = new Set(["kitchen", "stewarding", "engineering", "hse", "shift_engineer", "maint_supervisor", "finance", "hr", "it"]);
const DUPLICATES = new Set(["teamwork", "initiative", "communication", "guest", "internal"]); // already covered by Accor
for (const [key, set] of Object.entries(CRITERIA_SETS)) {
  if (set.accor) continue;
  const accor = ACCOR.criteria.map((c) => (c.id === "guest_focus" && BACK_OF_HOUSE.has(key) ? INTERNAL_FOCUS : c)).map((c) => ({ ...c, w: 50 / 7 }));
  const job = set.criteria.filter((c) => !DUPLICATES.has(c.id));
  const sum = job.reduce((t, c) => t + c.w, 0);
  CRITERIA_SETS[`accor_${key}`] = {
    ar: `قادة المستقبل (أكور) + ${set.ar}`, en: `Accor Future Leaders + ${set.en}`, accor: true, dept: key,
    criteria: [...accor, ...job.map((c) => ({ ...c, group: "job", max: 4, w: (c.w * 50) / sum }))],
  };
}
// The form a new appraisal gets: Accor + the employee's department criteria.
export const defaultSetFor = (department, jobTitle) => `accor_${setFor(department, jobTitle)}`;
