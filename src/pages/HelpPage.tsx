import { BookOpen, CheckCircle2, Clock3, MessageCircle, Phone, ShieldCheck, Star } from 'lucide-react';
import { PageHeading, Panel, Notice } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { CALL_SCRIPT } from '../data/callScript';

const steps = [
  { title: 'افتح «تذاكري اليوم»', text: 'في الصفحة الرئيسية تشوف مواعيد إعادة الاتصال المستحقة، والتذاكر المسندة إليك بالترتيب. ابدأ من الأعلى (الآن) ثم (اليوم).' },
  { title: 'افتح التذكرة', text: 'اضغط على اسم المتجر، وتشوف تفاصيل التقييم ونص السكربت وقوالب الرسائل الجاهزة.' },
  { title: 'اتصل وسجّل النتيجة', text: 'اضغط «اتصال سريع»، وبعد المكالمة اختر النتيجة: تم الرد / لم يرد / رقم غير صحيح / طلب الاتصال لاحقاً. إذا طلب التاجر موعداً اكتبه قبل الحفظ.' },
  { title: 'ثلاث محاولات كحد أقصى', text: 'المحاولة الرابعة غير متاحة. بعد الثالثة دون رد راجع الإغلاق مع مدير الجودة، ولا تعد التاجر بتعويض.' },
  { title: 'أكمل حقول المتابعة', text: 'بعد الرد املأ سبب عدم الرضا، الإجراء الذي اتخذته، ورضا التاجر. حقول الشيت تُكتب خلوية فقط ولا تمس العمود B.' },
  { title: 'أرسل رسالة واتساب جاهزة', text: 'من «قوالب الرسائل» اختر القالب المناسب، عدّل النص إذا احتجت، ثم انسخه أو افتح واتساب مباشرة.' },
  { title: 'أغلق التذكرة', text: 'عندما يُحل الموضوع ويوافق التاجر، غيّر حالة المتابعة إلى «مغلق». سيتوقف التنبيه المستحق للتذكرة.' },
];

const rules = [
  'لا تعد التاجر بتعويض أو مبلغ أو خصم غير معتمد.',
  'لا تكتب بيانات التاجر خارج حقول الشيت المعتمدة.',
  'اتصل في أوقات مختلفة لكل محاولة، ووثّق كل شيء داخل النظام.',
  'إذا ظهرت رسالة «تعارض في البيانات» حدّث الصفحة وأعد الإدخال، ولا تحاول مرتين بسرعة.',
  'التذاكر المتأخرة (24 ساعة دون إجراء) تظهر أولاً وتصلك تنبيهاتها.',
];

export function HelpPage() {
  const { profile } = useAuth();
  return (
    <div className="page-stack">
      <PageHeading eyebrow="دليل الاستخدام" title="كيف تشتغل على التذاكر" description={`مرجع سريع لموظف التقييمات. أهلاً ${profile?.fullName || ''}.`} />
      <Notice title="القاعدة الذهبية" tone="info">كل إجراء تسجّله يُنسب لحسابك، والشيت هو المرجع النهائي. ابدأ دائماً من «تذاكري اليوم».</Notice>
      <div className="help-grid">
        <Panel title="خطوات العمل" subtitle="بالترتيب">
          <ol className="help-steps">
            {steps.map((step, index) => <li key={step.title}><span>{index + 1}</span><div><strong>{step.title}</strong><p>{step.text}</p></div></li>)}
          </ol>
        </Panel>
        <div className="help-side">
          <Panel title="قواعد العمل">
            <ul className="help-rules">{rules.map((rule) => <li key={rule}><ShieldCheck size={15} /> {rule}</li>)}</ul>
          </Panel>
          <Panel title="المؤشرات ومعانيها">
            <ul className="help-rules">
              <li><Clock3 size={15} /> <b>متأخرة:</b> فاتت مهلة 24 ساعة دون إجراء.</li>
              <li><Star size={15} /> <b>الأولوية:</b> عاجل يظهر أولاً دائماً.</li>
              <li><Phone size={15} /> <b>محاولة x من 3:</b> كم مرة اتصلت بهذه التذكرة.</li>
              <li><MessageCircle size={15} /> <b>بلا حركة 24س:</b> تذكرة لم يُسجّل عليها شيء من مدة.</li>
              <li><CheckCircle2 size={15} /> <b>الخطوة التالية:</b> ما يجب فعله الآن على هذه التذكرة.</li>
            </ul>
          </Panel>
        </div>
      </div>
      <Panel title="نص المكالمة الأصلي" subtitle={CALL_SCRIPT.source}>
        <div className="help-script">
          <p className="script-intro">{CALL_SCRIPT.beforeCall}</p>
          {CALL_SCRIPT.stages.map((stage, index) => (
            <details key={stage.title} open={index === 0}>
              <summary><span className="script-step">{index + 1}</span><strong>{stage.title}</strong></summary>
              <p>{stage.merchantText}</p>
              <div className="script-stage-meta"><strong>ملاحظة للموظف:</strong> {stage.employeeNote}<br /><strong>شن تسجّل في الشيت:</strong> {stage.sheetFields}</div>
            </details>
          ))}
          <div className="script-rules"><strong>قواعد العمل</strong>{CALL_SCRIPT.rules.map((rule) => <p key={rule.title}><b>{rule.title}:</b> {rule.text}</p>)}</div>
        </div>
      </Panel>
      <p className="form-microcopy"><BookOpen size={13} /> للتعديل على هذا الدليل تواصل مع مدير النظام.</p>
    </div>
  );
}
