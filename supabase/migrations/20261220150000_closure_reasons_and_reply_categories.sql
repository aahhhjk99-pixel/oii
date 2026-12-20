-- 1) Administrative closure reasons live in Supabase (operational metadata; the sheet stays untouched).
create table if not exists public.ticket_closure_reasons (
  ticket_number text primary key,
  reason text not null,
  note text,
  closed_by uuid references auth.users (id) on delete set null,
  closed_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.ticket_closure_reasons enable row level security;
revoke all on public.ticket_closure_reasons from anon, authenticated;

-- 2) Reply templates can be tied to a dissatisfaction reason so the right replies are suggested.
alter table public.message_templates add column if not exists category text not null default 'عام';

insert into public.message_templates (name, body, sort_order, category)
select v.name, v.body, v.sort_order, v.category
from (values
  ('اعتذار عام', 'السلام عليكم ورحمة الله، معاك إدارة الجودة في النورس. وصلتنا ملاحظتك على تذكرة {{ticket}} ونعتذر منك على التجربة. نحبوا نفهموا منك شن صار بالضبط عشان نحسنوا الخدمة. متى يناسبك نتواصلوا معاك؟', 10, 'عام'),
  ('تأخر الرد على التذكرة', 'السلام عليكم، معاك إدارة الجودة في النورس بخصوص تذكرة {{ticket}} في {{store}}. نعتذر منك على تأخر الرد. الموضوع وصل للإدارة ونحنا نراجعوا سبب التأخير ونتابعوا معاك حل المشكلة. متى يناسبك الاتصال؟', 20, 'تأخر الرد على التذكرة'),
  ('إغلاق التذكرة بدون حل', 'السلام عليكم، معاك إدارة الجودة في النورس بخصوص تذكرة {{ticket}} في {{store}}. وصلتنا ملاحظتك إن التذكرة تقفلت قبل ما تنحل. نعتذر منك، نبي منك كود الطلبية وتفاصيل المشكلة باش نتابعوها من جديد.', 30, 'إغلاق التذكرة بدون حل'),
  ('الحل مؤقت والمشكلة رجعت', 'السلام عليكم، معاك إدارة الجودة في النورس بخصوص طلبية {{store}} (تذكرة {{ticket}}). نعتذر إن المشكلة رجعت. نرجو كود الطلبية والصور إن أمكن، ونرجعوا ليك بالتحديث أول ما نتابعوها مع الفريق المختص.', 40, 'الحل مؤقت والمشكلة رجعت'),
  ('أسلوب موظف الدعم', 'السلام عليكم، معاك إدارة الجودة في النورس. نعتذر منك على أسلوب التعامل في تذكرة {{ticket}}. كلامك وصل للإدارة ومحتاجين نسمعوا منك التفاصيل عشان نعالجوا الموضوع بشكل صحيح.', 50, 'أسلوب موظف الدعم'),
  ('تأخير التوصيل', 'السلام عليكم، معاك إدارة الجودة في النورس بخصوص طلبية {{store}} (تذكرة {{ticket}}). نعتذر منك على التأخير. نتابعوا مع شؤون المندوبين ونردوا عليك بالتحديث في أقرب وقت.', 60, 'تأخير التوصيل'),
  ('فقد أو كسر أو نقص', 'السلام عليكم، معاك إدارة الجودة في النورس بخصوص طلبية {{store}} (تذكرة {{ticket}}). نعتذر على هالمشكلة. نرجو منك الصور وقائمة الناقص إن أمكن، ونرجعوا ليك بعد ما نراجعوا مع المستودع.', 70, 'فقد أو كسر أو نقص'),
  ('مشكلة مع المندوب', 'السلام عليكم، معاك إدارة الجودة في النورس بخصوص تذكرة {{ticket}} في {{store}}. نعتذر منك على التعامل مع المندوب، ونتابعوا الموضوع مع شؤون المندوبين. نحتاجوا منك التفاصيل والوقت إن أمكن.', 80, 'مشكلة مع المندوب'),
  ('التعويض متأخر', 'السلام عليكم، معاك إدارة الجودة في النورس بخصوص تعويض طلبية {{store}} (تذكرة {{ticket}}). نعتذر على التأخير، نراجعوا حالة التعويض ونردوا عليك بالتحديث. (الإدارة فقط تحدد قيمة أو طريقة التعويض.)', 90, 'تأخر التعويض')
) as v(name, body, sort_order, category)
where not exists (select 1 from public.message_templates);
