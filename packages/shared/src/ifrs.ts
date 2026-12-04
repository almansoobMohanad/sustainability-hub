/*
  IFRS S1 and S2 reports: the ONE list of what a report asks. The API checks
  answers with it, the app builds the pages from it, and (later) the AI drafts
  from it. A rule decides what is asked, never the AI.

  The questions are in OUR words; `refs` point to the paragraphs of the
  standards they come from (IFRS S2 unless they say S1). No text of the
  standards is copied here. The references still have to be checked against
  the official text by someone who has it.

  Two report types use the same question keys, so a report can move up from
  Starter to IFRS S2 and keep its answers:
    starter  a short climate report; makes no claim about IFRS
    s2       IFRS S2 (climate) with the climate parts of IFRS S1

  Keys (sections, questions, options, reliefs) are STORED: never rename one.
  A change to the list gets a new IFRS_LIST_VERSION; each report keeps the
  version it was started with.
*/

export const IFRS_LIST_VERSION = '2026.1'

export const IFRS_REPORT_TYPES = ['starter', 's2'] as const
export type IfrsReportType = (typeof IFRS_REPORT_TYPES)[number]

export const IFRS_REPORT_TYPE_INFO: Record<IfrsReportType, { label: string; info: string }> = {
  starter: {
    label: 'Starter climate report',
    info: 'A short climate report built on the same questions. It makes no claim about IFRS, and can become an IFRS S2 report later.',
  },
  s2: {
    label: 'IFRS S2 (climate)',
    info: 'Climate-related disclosures as IFRS S2 asks for them, with the general parts of IFRS S1 they need.',
  },
}

/*
  National Sustainability Reporting Framework (Securities Commission
  Malaysia, FAQ of 14 Jan 2026): who must report from which annual period,
  and for how many periods the transition reliefs last.
*/
export const NSRF_GROUPS = ['group_1', 'group_2', 'group_3', 'voluntary'] as const
export type NsrfGroup = (typeof NSRF_GROUPS)[number]

export const NSRF_GROUP_INFO: Record<NsrfGroup, { label: string; info: string; from?: number; reliefPeriods?: number }> = {
  group_1: {
    label: 'Group 1',
    info: 'Main Market companies with a market capitalisation of RM2 billion or more.',
    from: 2025,
    reliefPeriods: 2,
  },
  group_2: { label: 'Group 2', info: 'Other Main Market companies.', from: 2026, reliefPeriods: 2 },
  group_3: {
    label: 'Group 3',
    info: 'ACE Market companies, and large non-listed companies (revenue of RM2 billion or more).',
    from: 2027,
    reliefPeriods: 3,
  },
  voluntary: { label: 'Voluntary', info: 'Not required to report yet, for example a small or medium company.' },
}

/** Transition reliefs a report can use; each one used needs a reason, which the report states */
export const IFRS_RELIEFS = ['climate_first', 'principal_segments', 'no_scope_3', 'no_comparatives'] as const
export type IfrsRelief = (typeof IFRS_RELIEFS)[number]

export const IFRS_RELIEF_INFO: Record<IfrsRelief, { label: string; info: string; refs: string[] }> = {
  climate_first: {
    label: 'Climate first',
    info: 'Report only on climate-related risks and opportunities, not yet on other sustainability topics.',
    refs: ['S1 E5-E6', 'NSRF'],
  },
  principal_segments: {
    label: 'Principal business segments',
    info: 'Report on the principal business segments only, not yet on the whole group.',
    refs: ['NSRF'],
  },
  no_scope_3: {
    label: 'No Scope 3 emissions yet',
    info: 'Leave out Scope 3 emissions, except categories a regulator already requires.',
    refs: ['C4(b)', 'NSRF'],
  },
  no_comparatives: {
    label: 'No comparative figures',
    info: 'In the first year of reporting, figures for the year before are not needed.',
    refs: ['S1 E3', 'C3'],
  },
}

/*
  What a question holds:
    line    one short line
    text    a written answer, several lines
    choice  one of the options
    multi   several of the options
    number  a number (with `unit`)
*/
export type IfrsQuestionKind = 'line' | 'text' | 'choice' | 'multi' | 'number'

export type IfrsOption = { id: string; label: string }

export type IfrsQuestion = {
  /** Stored; never rename */
  key: string
  /** The question, as people see it */
  label: string
  /** More about what a good answer covers (shown behind an (i)) */
  info?: string
  kind: IfrsQuestionKind
  options?: IfrsOption[]
  unit?: string
  /** starter: asked in both report types; s2: only in IFRS S2 reports */
  level: IfrsReportType
  /** Not needed for the section to be complete */
  optional?: true
  /** "Doesn't apply" isn't possible (it is, with a reason, for every other question) */
  required?: true
  /** Only asked when another question's answer is (or includes) one of these options */
  showIf?: { key: string; is: string[] }
  /** Not asked when the report uses this relief */
  unlessRelief?: IfrsRelief
  refs: string[]
}

export type IfrsSection = {
  /** Stored; never rename */
  id: string
  title: string
  info: string
  /** starter: in both report types; s2: only in IFRS S2 reports */
  level: IfrsReportType
  refs: string[]
  questions: IfrsQuestion[]
}

const YES_NO: IfrsOption[] = [
  { id: 'yes', label: 'Yes' },
  { id: 'no', label: 'No' },
]

/** The 15 Scope 3 categories of the GHG Protocol */
export const SCOPE_3_CATEGORIES: IfrsOption[] = [
  { id: 'c1', label: '1. Purchased goods and services' },
  { id: 'c2', label: '2. Capital goods' },
  { id: 'c3', label: '3. Fuel- and energy-related activities' },
  { id: 'c4', label: '4. Upstream transportation and distribution' },
  { id: 'c5', label: '5. Waste generated in operations' },
  { id: 'c6', label: '6. Business travel' },
  { id: 'c7', label: '7. Employee commuting' },
  { id: 'c8', label: '8. Upstream leased assets' },
  { id: 'c9', label: '9. Downstream transportation and distribution' },
  { id: 'c10', label: '10. Processing of sold products' },
  { id: 'c11', label: '11. Use of sold products' },
  { id: 'c12', label: '12. End-of-life treatment of sold products' },
  { id: 'c13', label: '13. Downstream leased assets' },
  { id: 'c14', label: '14. Franchises' },
  { id: 'c15', label: '15. Investments' },
]

export const IFRS_SECTIONS: IfrsSection[] = [
  {
    id: 'about',
    title: 'About this report',
    info: 'Who the report is about, the period it covers, and the judgements behind it. The financial year and the reliefs used are in the report settings.',
    level: 'starter',
    refs: ['S1 20', 'S1 64-69', 'S1 74-82'],
    questions: [
      {
        key: 'entity_name',
        label: 'Name of the reporting entity',
        info: 'The same company or group as in your financial statements.',
        kind: 'line',
        level: 'starter',
        required: true,
        refs: ['S1 20'],
      },
      {
        key: 'entity_scope',
        label: 'What does the report cover?',
        info: 'For a group: the parent and its subsidiaries, as in the financial statements. Name anything left out and why.',
        kind: 'text',
        level: 'starter',
        required: true,
        refs: ['S1 20', 'S1 B38'],
      },
      {
        key: 'financial_statements',
        label: 'Which financial statements does this report go with?',
        info: 'For example the annual report for the same financial year, and where it is published.',
        kind: 'text',
        level: 's2',
        refs: ['S1 20', 'S1 64'],
      },
      {
        key: 'judgements',
        label: 'Which judgements most affected what this report says?',
        info: 'For example which risks and opportunities you treated as important enough to report, and why.',
        kind: 'text',
        level: 's2',
        refs: ['S1 74-76'],
      },
      {
        key: 'uncertainty',
        label: 'Which amounts in this report are most uncertain, and why?',
        info: 'Estimates and assumptions behind amounts such as Scope 3 emissions or financial effects.',
        kind: 'text',
        level: 's2',
        refs: ['S1 77-82'],
      },
      {
        key: 'restated',
        label: 'Did you change any figure reported last year? Which one, and why?',
        info: 'Corrections of errors and changes of method or estimate.',
        kind: 'text',
        level: 's2',
        optional: true,
        unlessRelief: 'no_comparatives',
        refs: ['S1 B49-B59'],
      },
    ],
  },
  {
    id: 'governance',
    title: 'Governance',
    info: 'Who oversees climate-related risks and opportunities, and how management handles them.',
    level: 'starter',
    refs: ['5-7'],
    questions: [
      {
        key: 'oversight_body',
        label: 'Which board, committee or person oversees climate-related risks and opportunities?',
        kind: 'text',
        level: 'starter',
        refs: ['6(a)'],
      },
      {
        key: 'oversight_mandate',
        label: 'Where are these responsibilities written down?',
        info: 'For example terms of reference, a board charter, role descriptions or policies.',
        kind: 'text',
        level: 's2',
        refs: ['6(a)(i)'],
      },
      {
        key: 'oversight_skills',
        label: 'How do you make sure the people overseeing climate matters have the skills they need?',
        kind: 'text',
        level: 's2',
        refs: ['6(a)(ii)'],
      },
      {
        key: 'oversight_informed',
        label: 'How, and how often, are they informed about climate matters?',
        kind: 'text',
        level: 'starter',
        refs: ['6(a)(iii)'],
      },
      {
        key: 'oversight_decisions',
        label: 'How do they take climate matters into account in strategy, major decisions and risk management?',
        info: 'Include trade-offs, for example between cost and lower emissions.',
        kind: 'text',
        level: 's2',
        refs: ['6(a)(iv)'],
      },
      {
        key: 'oversight_targets',
        label: 'How do they set climate targets and follow their progress?',
        kind: 'text',
        level: 's2',
        refs: ['6(a)(v)'],
      },
      {
        key: 'management_role',
        label: 'Which management position or committee handles climate matters, and how is it overseen?',
        kind: 'text',
        level: 'starter',
        refs: ['6(b)(i)'],
      },
      {
        key: 'management_controls',
        label: 'Which controls and procedures support this, and how do they work with other functions?',
        info: 'For example finance, risk management, operations and internal audit.',
        kind: 'text',
        level: 's2',
        refs: ['6(b)(ii)'],
      },
    ],
  },
  {
    id: 'risks_opportunities',
    title: 'Climate risks and opportunities',
    info: 'The climate-related risks and opportunities that could affect the company, and when.',
    level: 'starter',
    refs: ['10-12'],
    questions: [
      {
        key: 'risks',
        label: 'Which climate-related risks could affect the company?',
        info: 'For each risk: is it physical (for example floods or heat) or a transition risk (for example new rules, carbon prices or changing demand)? Could it happen in the short, medium or long term?',
        kind: 'text',
        level: 'starter',
        refs: ['10(a)', '10(b)', '10(c)'],
      },
      {
        key: 'opportunities',
        label: 'Which climate-related opportunities could affect the company?',
        info: 'For each: could it happen in the short, medium or long term?',
        kind: 'text',
        level: 'starter',
        refs: ['10(a)', '10(c)'],
      },
      {
        key: 'time_horizons',
        label: 'What do short, medium and long term mean for you?',
        info: 'In years, and how they match the periods you plan and decide for.',
        kind: 'text',
        level: 's2',
        refs: ['10(d)'],
      },
      {
        key: 'industry_topics',
        label: 'Which topics for your industry did you consider?',
        info: 'The industry-based guidance for your industry (SASB Standards), and whether its topics apply to you.',
        kind: 'text',
        level: 's2',
        refs: ['11-12'],
      },
    ],
  },
  {
    id: 'strategy',
    title: 'Strategy and decision-making',
    info: 'How the company responds to its climate-related risks and opportunities, including any transition plan.',
    level: 's2',
    refs: ['14'],
    questions: [
      {
        key: 'business_changes',
        label: 'How are you changing your business model and where you spend resources?',
        kind: 'text',
        level: 's2',
        refs: ['14(a)(i)'],
      },
      {
        key: 'direct_efforts',
        label: 'What are you doing yourselves to cut emissions or adapt to climate change?',
        info: 'For example new equipment, processes, energy sources or protecting sites.',
        kind: 'text',
        level: 's2',
        refs: ['14(a)(ii)'],
      },
      {
        key: 'indirect_efforts',
        label: 'What are you doing with customers and suppliers?',
        kind: 'text',
        level: 's2',
        refs: ['14(a)(iii)'],
      },
      {
        key: 'transition_plan',
        label: 'Do you have a climate transition plan?',
        kind: 'choice',
        options: [
          { id: 'yes', label: 'Yes' },
          { id: 'in_progress', label: 'Being prepared' },
          { id: 'no', label: 'No' },
        ],
        level: 's2',
        refs: ['14(a)(iv)'],
      },
      {
        key: 'transition_plan_details',
        label: 'What are the plan’s key assumptions, and what does it depend on?',
        kind: 'text',
        level: 's2',
        showIf: { key: 'transition_plan', is: ['yes', 'in_progress'] },
        refs: ['14(a)(iv)'],
      },
      {
        key: 'targets_plan',
        label: 'How do you plan to reach your climate targets?',
        kind: 'text',
        level: 's2',
        refs: ['14(a)(v)'],
      },
      {
        key: 'resourcing',
        label: 'How are these plans paid for and staffed, now and later?',
        kind: 'text',
        level: 's2',
        refs: ['14(b)'],
      },
      {
        key: 'progress',
        label: 'What progress did you make on plans described in earlier reports?',
        kind: 'text',
        level: 's2',
        optional: true,
        refs: ['14(c)'],
      },
    ],
  },
  {
    id: 'business_model',
    title: 'Business model and value chain',
    info: 'How climate-related risks and opportunities affect the business model and value chain, and where.',
    level: 's2',
    refs: ['13'],
    questions: [
      {
        key: 'effects',
        label: 'How do they affect your business model and value chain, now and later?',
        info: 'The value chain includes suppliers, transport, customers and the use of your products.',
        kind: 'text',
        level: 's2',
        refs: ['13(a)'],
      },
      {
        key: 'concentration',
        label: 'Where are they concentrated?',
        info: 'For example regions, sites, types of assets or parts of the value chain.',
        kind: 'text',
        level: 's2',
        refs: ['13(b)'],
      },
    ],
  },
  {
    id: 'financial_effects',
    title: 'Financial effects',
    info: 'How climate-related risks and opportunities affect the financial position, performance and cash flows.',
    level: 's2',
    refs: ['15-21'],
    questions: [
      {
        key: 'current_effects',
        label: 'How did climate matters affect your financial position, performance and cash flows this year?',
        kind: 'text',
        level: 's2',
        refs: ['16(a)'],
      },
      {
        key: 'next_year_adjustments',
        label: 'Could any of them significantly change the value of assets or liabilities next year?',
        info: 'For example an impairment of equipment, or a provision for a site at risk of flooding.',
        kind: 'text',
        level: 's2',
        refs: ['16(b)'],
      },
      {
        key: 'position_outlook',
        label: 'How do you expect your financial position to change in the short, medium and long term?',
        info: 'Include planned investments, disposals and how they will be funded.',
        kind: 'text',
        level: 's2',
        refs: ['16(c)'],
      },
      {
        key: 'performance_outlook',
        label: 'How do you expect your financial performance and cash flows to change in the short, medium and long term?',
        kind: 'text',
        level: 's2',
        refs: ['16(d)'],
      },
      {
        key: 'amounts_given',
        label: 'Can you give amounts for these effects?',
        kind: 'choice',
        options: [
          { id: 'yes', label: 'Yes' },
          { id: 'partly', label: 'Partly' },
          { id: 'no', label: 'No' },
        ],
        level: 's2',
        refs: ['18-21'],
      },
      {
        key: 'amounts_reason',
        label: 'Why can’t you give amounts for all of them?',
        info: 'For example the effects can’t be separated from others, the estimates would be too uncertain, or you lack the skills or resources.',
        kind: 'text',
        level: 's2',
        showIf: { key: 'amounts_given', is: ['partly', 'no'] },
        refs: ['19-21'],
      },
    ],
  },
  {
    id: 'resilience',
    title: 'Climate resilience',
    info: 'How well the strategy and business model could cope with climate change, based on scenario analysis.',
    level: 's2',
    refs: ['22'],
    questions: [
      {
        key: 'assessment',
        label: 'How resilient are your strategy and business model to climate change?',
        kind: 'text',
        level: 's2',
        refs: ['22(a)'],
      },
      {
        key: 'implications',
        label: 'What do the results mean for your strategy, and how would you respond?',
        kind: 'text',
        level: 's2',
        refs: ['22(a)(i)'],
      },
      {
        key: 'uncertainties',
        label: 'What are the main uncertainties in this assessment?',
        kind: 'text',
        level: 's2',
        refs: ['22(a)(ii)'],
      },
      {
        key: 'capacity_to_adapt',
        label: 'How could you adapt your strategy and business model over time?',
        info: 'Your financial resources, whether existing assets can be changed or replaced, and current and planned investments.',
        kind: 'text',
        level: 's2',
        refs: ['22(a)(iii)'],
      },
      {
        key: 'scenarios',
        label: 'Which climate scenarios did you use, from which sources, and why are they relevant?',
        info: 'Include one in line with the latest international agreement on climate change (the Paris Agreement), or say why not. Say whether they cover physical risks, transition risks or both, and for which time horizons and parts of the business.',
        kind: 'text',
        level: 's2',
        refs: ['22(b)(i)'],
      },
      {
        key: 'assumptions',
        label: 'What were the key assumptions?',
        info: 'For example climate policies, the economy, local conditions (weather, land, infrastructure), energy mix and technology.',
        kind: 'text',
        level: 's2',
        refs: ['22(b)(ii)'],
      },
      {
        key: 'analysis_date',
        label: 'When was the scenario analysis done?',
        kind: 'line',
        level: 's2',
        refs: ['22(b)(iii)'],
      },
    ],
  },
  {
    id: 'risk_management',
    title: 'Risk management',
    info: 'How the company finds, assesses, prioritises and monitors climate-related risks and opportunities.',
    level: 's2',
    refs: ['24-26'],
    questions: [
      {
        key: 'identify',
        label: 'How do you find climate-related risks?',
        info: 'The information you use (data sources) and which parts of the business it covers.',
        kind: 'text',
        level: 's2',
        refs: ['25(a)(i)'],
      },
      {
        key: 'scenario_use',
        label: 'Do you use scenario analysis to find them? How?',
        kind: 'text',
        level: 's2',
        refs: ['25(a)(ii)'],
      },
      {
        key: 'assess',
        label: 'How do you judge how likely and how serious each risk is?',
        info: 'For example a risk matrix, thresholds in ringgit, or other criteria.',
        kind: 'text',
        level: 's2',
        refs: ['25(a)(iii)'],
      },
      {
        key: 'prioritise',
        label: 'How do climate risks rank against other risks?',
        kind: 'text',
        level: 's2',
        refs: ['25(a)(iv)'],
      },
      {
        key: 'monitor',
        label: 'How do you monitor them?',
        kind: 'text',
        level: 's2',
        refs: ['25(a)(v)'],
      },
      {
        key: 'process_changes',
        label: 'What changed in these processes since the last report?',
        kind: 'text',
        level: 's2',
        optional: true,
        refs: ['25(a)(vi)'],
      },
      {
        key: 'opportunities_process',
        label: 'How do you find, assess and monitor climate-related opportunities?',
        kind: 'text',
        level: 's2',
        refs: ['25(b)'],
      },
      {
        key: 'integration',
        label: 'How is this part of your overall risk management?',
        kind: 'text',
        level: 's2',
        refs: ['25(c)'],
      },
    ],
  },
  {
    id: 'emissions',
    title: 'Greenhouse gas emissions',
    info: 'How the emissions were measured, and the financial year’s figures (Scope 1, 2 and 3), worked out from your verified entries.',
    level: 'starter',
    refs: ['29(a)'],
    questions: [
      {
        key: 'consolidation',
        label: 'Which consolidation approach do you use?',
        info: 'Which companies’ and sites’ emissions you count, as defined by the GHG Protocol.',
        kind: 'choice',
        options: [
          { id: 'operational_control', label: 'Operational control' },
          { id: 'financial_control', label: 'Financial control' },
          { id: 'equity_share', label: 'Equity share' },
        ],
        level: 'starter',
        refs: ['29(a)(iii)', 'B26-B29'],
      },
      {
        key: 'standard',
        label: 'Were the emissions measured with the GHG Protocol Corporate Standard?',
        kind: 'choice',
        options: [
          { id: 'yes', label: 'Yes' },
          { id: 'other', label: 'No, with another method a regulator requires' },
        ],
        level: 's2',
        refs: ['29(a)(ii)'],
      },
      {
        key: 'other_method',
        label: 'Which method, and which regulator requires it?',
        kind: 'text',
        level: 's2',
        showIf: { key: 'standard', is: ['other'] },
        refs: ['29(a)(ii)'],
      },
      {
        key: 'approach',
        label: 'How did you measure them?',
        info: 'The data you used (for example bills and fuel records), the emission factors and their sources, assumptions, and why you chose them.',
        kind: 'text',
        level: 's2',
        refs: ['29(a)(iii)'],
      },
      {
        key: 'approach_changes',
        label: 'What changed in how you measure them since the last report, and why?',
        kind: 'text',
        level: 's2',
        optional: true,
        refs: ['29(a)(iii)'],
      },
      {
        key: 'other_investees',
        label: 'Emissions of associates, joint ventures and unconsolidated subsidiaries',
        info: 'Scope 1 and 2 emissions of companies outside your consolidated group, shown apart from the group’s.',
        kind: 'text',
        level: 's2',
        optional: true,
        refs: ['29(a)(iv)'],
      },
      {
        key: 'energy_contracts',
        label: 'Do you buy renewable energy through contracts or certificates? Describe them.',
        info: 'For example green tariffs or renewable energy certificates. Scope 2 itself is reported for the grid you use (location-based).',
        kind: 'text',
        level: 's2',
        optional: true,
        refs: ['29(a)(v)'],
      },
      {
        key: 'scope_3_categories',
        label: 'Which Scope 3 categories are included?',
        kind: 'multi',
        options: SCOPE_3_CATEGORIES,
        level: 's2',
        unlessRelief: 'no_scope_3',
        refs: ['29(a)(vi)'],
      },
    ],
  },
  {
    id: 'climate_metrics',
    title: 'Other climate metrics',
    info: 'The other measures every company reports: exposure to risks, opportunities, investment, carbon prices and pay.',
    level: 's2',
    refs: ['29(b)-(g)'],
    questions: [
      {
        key: 'transition_exposure',
        label: 'How much of your assets or business is vulnerable to transition risks?',
        info: 'An amount and a percentage, for example of revenue or assets.',
        kind: 'text',
        level: 's2',
        refs: ['29(b)'],
      },
      {
        key: 'physical_exposure',
        label: 'How much of your assets or business is vulnerable to physical risks?',
        info: 'An amount and a percentage, for example of sites or assets in flood areas.',
        kind: 'text',
        level: 's2',
        refs: ['29(c)'],
      },
      {
        key: 'opportunity_alignment',
        label: 'How much of your assets or business is in line with climate-related opportunities?',
        kind: 'text',
        level: 's2',
        refs: ['29(d)'],
      },
      {
        key: 'capital_deployed',
        label: 'How much did you invest or spend on climate-related risks and opportunities?',
        info: 'Capital expenditure, financing or investment, in ringgit.',
        kind: 'text',
        level: 's2',
        refs: ['29(e)'],
      },
      {
        key: 'carbon_price_used',
        label: 'Do you use an internal carbon price in decisions?',
        kind: 'choice',
        options: YES_NO,
        level: 's2',
        refs: ['29(f)(i)'],
      },
      {
        key: 'carbon_price',
        label: 'Internal carbon price',
        kind: 'number',
        unit: 'RM per tonne CO2e',
        level: 's2',
        showIf: { key: 'carbon_price_used', is: ['yes'] },
        refs: ['29(f)(ii)'],
      },
      {
        key: 'carbon_price_how',
        label: 'How do you use it?',
        kind: 'text',
        level: 's2',
        showIf: { key: 'carbon_price_used', is: ['yes'] },
        refs: ['29(f)(i)'],
      },
      {
        key: 'remuneration_linked',
        label: 'Is executive pay linked to climate matters?',
        kind: 'choice',
        options: YES_NO,
        level: 's2',
        refs: ['29(g)(i)'],
      },
      {
        key: 'remuneration_how',
        label: 'How is it linked?',
        kind: 'text',
        level: 's2',
        showIf: { key: 'remuneration_linked', is: ['yes'] },
        refs: ['29(g)(i)'],
      },
      {
        key: 'remuneration_share',
        label: 'Share of executive pay this year linked to climate matters',
        kind: 'number',
        unit: '%',
        level: 's2',
        showIf: { key: 'remuneration_linked', is: ['yes'] },
        refs: ['29(g)(ii)'],
      },
    ],
  },
  {
    id: 'industry_metrics',
    title: 'Industry metrics',
    info: 'Measures specific to your industry. For now you type them in.',
    level: 's2',
    refs: ['32'],
    questions: [
      {
        key: 'industry',
        label: 'Which industry do you report for?',
        info: 'The industry in the industry-based guidance (SASB Standards) that fits your business best.',
        kind: 'line',
        level: 's2',
        refs: ['32'],
      },
      {
        key: 'metrics',
        label: 'Your industry metrics and their values',
        info: 'One per line: the metric, its value and unit, and the period.',
        kind: 'text',
        level: 's2',
        refs: ['32'],
      },
    ],
  },
  {
    id: 'targets',
    title: 'Targets',
    info: 'The climate targets the company has set, and progress towards them.',
    level: 'starter',
    refs: ['33-37'],
    questions: [
      {
        key: 'has_targets',
        label: 'Do you have climate targets?',
        info: 'Including targets a law or regulation requires.',
        kind: 'choice',
        options: YES_NO,
        level: 'starter',
        required: true,
        refs: ['33'],
      },
      {
        key: 'targets',
        label: 'Describe each target',
        info: 'What it measures; its goal (for example cutting emissions or adapting); which part of the company; the period; the base year; milestones; and whether it is absolute or per unit (intensity).',
        kind: 'text',
        level: 'starter',
        showIf: { key: 'has_targets', is: ['yes'] },
        refs: ['33(a)-(g)'],
      },
      {
        key: 'targets_progress',
        label: 'What progress did you make towards each target?',
        info: 'Including trends or changes in performance.',
        kind: 'text',
        level: 'starter',
        showIf: { key: 'has_targets', is: ['yes'] },
        refs: ['35'],
      },
      {
        key: 'international_agreement',
        label: 'How did the Paris Agreement or Malaysia’s climate commitments shape your targets?',
        kind: 'text',
        level: 's2',
        showIf: { key: 'has_targets', is: ['yes'] },
        refs: ['33(h)'],
      },
      {
        key: 'targets_review',
        label: 'Did a third party check any target? How do you review your targets?',
        kind: 'text',
        level: 's2',
        showIf: { key: 'has_targets', is: ['yes'] },
        refs: ['34(a)', '34(b)'],
      },
      {
        key: 'targets_metrics',
        label: 'Which measures do you use to follow progress?',
        kind: 'text',
        level: 's2',
        showIf: { key: 'has_targets', is: ['yes'] },
        refs: ['34(c)'],
      },
      {
        key: 'targets_revised',
        label: 'Did you change any target? What, and why?',
        kind: 'text',
        level: 's2',
        optional: true,
        showIf: { key: 'has_targets', is: ['yes'] },
        refs: ['34(d)'],
      },
      {
        key: 'ghg_targets',
        label: 'For emissions targets: which gases and scopes do they cover, are they gross or net, and do they follow a sector approach?',
        info: 'A net target also needs the gross target next to it.',
        kind: 'text',
        level: 's2',
        showIf: { key: 'has_targets', is: ['yes'] },
        refs: ['36(a)-(d)'],
      },
      {
        key: 'carbon_credits',
        label: 'Do you plan to use carbon credits to reach a target?',
        kind: 'choice',
        options: YES_NO,
        level: 's2',
        showIf: { key: 'has_targets', is: ['yes'] },
        refs: ['36(e)'],
      },
      {
        key: 'carbon_credits_details',
        label: 'Describe the carbon credits',
        info: 'How much you rely on them, who checks or certifies them, whether they remove or avoid emissions, nature-based or technological, and anything else that shows they are credible.',
        kind: 'text',
        level: 's2',
        showIf: { key: 'carbon_credits', is: ['yes'] },
        refs: ['36(e)'],
      },
    ],
  },
]

/* ---------- Report settings ---------- */

export type IfrsReliefUse = { relief: IfrsRelief; reason: string }

export type IfrsSetup = {
  type: IfrsReportType
  nsrfGroup: NsrfGroup
  /** The first report under IFRS S1 and S2 (some reliefs only apply then) */
  firstReport: boolean
  reliefs: IfrsReliefUse[]
}

export const IFRS_LIMITS = {
  reasonLength: 1_000,
  lineLength: 300,
  textLength: 10_000,
  /** A section's written text */
  sectionTextLength: 20_000,
  /** Answers in one save (the page autosaves a few at a time) */
  changesPerSave: 100,
  /** How many financial years back a new report can be for */
  yearsBack: 5,
} as const

/**
 * Text Postgres can store: no NUL character and no half of a surrogate pair
 * (both make the database refuse the whole save).
 */
export const isStorableText = (text: string) =>
  !text.includes('\0') && !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text)

/**
 * A financial year by the month and year it ends: "FY ending June 2026" runs
 * from 1 July 2025 to 30 June 2026. Dates as YYYY-MM-DD.
 */
export function financialYear(endYear: number, endMonth: number) {
  const start = endMonth === 12 ? { year: endYear, month: 1 } : { year: endYear - 1, month: endMonth + 1 }
  const lastDay = new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate()
  const pad = (n: number) => String(n).padStart(2, '0')
  return {
    start: `${start.year}-${pad(start.month)}-01`,
    end: `${endYear}-${pad(endMonth)}-${pad(lastDay)}`,
  }
}

/** The reliefs a report may use. Only for IFRS S2 reports (a Starter report claims nothing). */
export function availableReliefs({
  type,
  nsrfGroup,
  firstReport,
  periodStartYear,
}: Pick<IfrsSetup, 'type' | 'nsrfGroup' | 'firstReport'> & { periodStartYear: number }): IfrsRelief[] {
  if (type !== 's2') return []
  const { from, reliefPeriods } = NSRF_GROUP_INFO[nsrfGroup]
  // Voluntary, or before the group must report: the transition reliefs are open to it
  const index = from === undefined ? 0 : Math.max(0, periodStartYear - from)
  const withinTransition = reliefPeriods === undefined || index < reliefPeriods
  return IFRS_RELIEFS.filter((relief) => (relief === 'no_comparatives' ? firstReport : withinTransition))
}

/**
 * The financial years a new report can be for, newest first, by the year they
 * end in: the ones that have started by `today` (YYYY-MM-DD), going back
 * IFRS_LIMITS.yearsBack years. With a June year end, on 3 Dec 2026 that's
 * FY2027 (started 1 Jul 2026) down to FY2022.
 */
export function startedFinancialYears(endMonth: number, today: string) {
  const thisYear = Number(today.slice(0, 4))
  const newest = financialYear(thisYear + 1, endMonth).start <= today ? thisYear + 1 : thisYear
  return Array.from({ length: IFRS_LIMITS.yearsBack + 1 }, (_, index) => newest - index)
}

/** "FY2026 (Jul 2025 to Jun 2026)", or "2026" when the financial year is the calendar year */
export function financialYearLabel(year: number, endMonth: number) {
  if (endMonth === 12) return String(year)
  const { start, end } = financialYear(year, endMonth)
  const month = (date: string) =>
    new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' })
  return `FY${year} (${month(start)} to ${month(end)})`
}

/* ---------- Answers ---------- */

/** A stored answer: a value, or "doesn't apply" with the reason */
export type IfrsAnswer = { value: string | string[] | number } | { notApplicable: string }
export type IfrsAnswers = Record<string, IfrsAnswer>

/** Answers are stored per question as "<section>.<question>" */
export const answerKey = (section: string, question: string) => `${section}.${question}`

export const IFRS_QUESTIONS = new Map(
  IFRS_SECTIONS.flatMap((section) => section.questions.map((question) => [answerKey(section.id, question.key), { section, question }] as const)),
)

type Context = { setup: Pick<IfrsSetup, 'type' | 'reliefs'>; answers: IfrsAnswers }

const includesLevel = (type: IfrsReportType, level: IfrsReportType) => type === 's2' || level === 'starter'

export const reportSections = (type: IfrsReportType) => IFRS_SECTIONS.filter((section) => includesLevel(type, section.level))

function optionsOf(answer: IfrsAnswer | undefined): string[] {
  if (!answer || !('value' in answer)) return []
  return Array.isArray(answer.value) ? answer.value : [String(answer.value)]
}

/** The questions of a section asked in this report, given its settings and answers */
export function askedQuestions(section: IfrsSection, { setup, answers }: Context) {
  const used = new Set(setup.reliefs.map((use) => use.relief))
  return section.questions.filter((question) => {
    if (!includesLevel(setup.type, question.level)) return false
    if (question.unlessRelief && used.has(question.unlessRelief)) return false
    if (question.showIf) {
      const answer = answers[answerKey(section.id, question.showIf.key)]
      if (!optionsOf(answer).some((option) => question.showIf!.is.includes(option))) return false
    }
    return true
  })
}

export function isAnswered(answer: IfrsAnswer | undefined) {
  if (!answer) return false
  if ('notApplicable' in answer) return answer.notApplicable.trim() !== ''
  const { value } = answer
  return Array.isArray(value) ? value.length > 0 : typeof value === 'number' ? Number.isFinite(value) : value.trim() !== ''
}

/** What a section still needs: the required questions without an answer */
export function sectionProgress(section: IfrsSection, context: Context) {
  const asked = askedQuestions(section, context)
  const needed = asked.filter((question) => !question.optional)
  const missing = needed.filter((question) => !isAnswered(context.answers[answerKey(section.id, question.key)]))
  const answered = asked.filter((question) => isAnswered(context.answers[answerKey(section.id, question.key)]))
  return {
    asked: asked.length,
    answered: answered.length,
    missing: missing.map((question) => question.key),
    complete: missing.length === 0,
  }
}

/**
 * Checks one answer as people send it; the API stores only what this accepts.
 * null removes the answer.
 */
export function parseIfrsAnswer(
  question: IfrsQuestion,
  input: unknown,
): { ok: true; answer: IfrsAnswer | null } | { ok: false; message: string } {
  if (input === null) return { ok: true, answer: null }
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, message: 'Not an answer.' }
  const record = input as Record<string, unknown>

  if ('notApplicable' in record) {
    if (question.required) return { ok: false, message: 'This question must be answered.' }
    const reason = record.notApplicable
    if (typeof reason !== 'string' || reason.trim() === '') return { ok: false, message: 'Say why it doesn’t apply.' }
    if (reason.length > IFRS_LIMITS.reasonLength) return { ok: false, message: 'The reason is too long.' }
    if (!isStorableText(reason)) return { ok: false, message: 'The reason contains characters that can’t be saved.' }
    return { ok: true, answer: { notApplicable: reason } }
  }

  const value = record.value
  const ids = new Set((question.options ?? []).map((option) => option.id))
  switch (question.kind) {
    case 'line':
    case 'text': {
      const limit = question.kind === 'line' ? IFRS_LIMITS.lineLength : IFRS_LIMITS.textLength
      if (typeof value !== 'string') return { ok: false, message: 'Enter text.' }
      if (!isStorableText(value)) return { ok: false, message: 'The text contains characters that can’t be saved.' }
      if (value.length > limit) return { ok: false, message: `Use at most ${limit.toLocaleString('en-GB')} characters.` }
      return { ok: true, answer: { value } }
    }
    case 'choice':
      if (typeof value !== 'string' || !ids.has(value)) return { ok: false, message: 'Choose one of the options.' }
      return { ok: true, answer: { value } }
    case 'multi': {
      if (!Array.isArray(value) || value.some((id) => typeof id !== 'string' || !ids.has(id))) {
        return { ok: false, message: 'Choose from the options.' }
      }
      // In the order of the options, each once
      const chosen = new Set(value as string[])
      return { ok: true, answer: { value: (question.options ?? []).map((option) => option.id).filter((id) => chosen.has(id)) } }
    }
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return { ok: false, message: 'Enter a number, 0 or more.' }
      if (question.unit === '%' && value > 100) return { ok: false, message: 'Enter a percentage up to 100.' }
      return { ok: true, answer: { value } }
  }
}

/* ---------- Sections: written text, owner, approval ---------- */

/*
  Where a section stands. Worked out from its answers, its text and its last
  approval, never stored, so the app and the API always agree:
    not_started        nothing answered or written yet
    needs_information  a required question has no answer (or reason) yet
    ready_to_write     everything needed is answered; the text isn't written yet
    to_review          answered and written; waiting for someone to approve it
    approved           approved, unchanged since
    check_again        approved, but its answers, text or the report settings changed since
*/
export const IFRS_SECTION_STATUSES = [
  'not_started',
  'needs_information',
  'ready_to_write',
  'to_review',
  'approved',
  'check_again',
] as const
export type IfrsSectionStatus = (typeof IFRS_SECTION_STATUSES)[number]

/** What the database keeps per section (see sectionStatus) */
export type IfrsSectionState = { text: string; approvedAt: string | null; needsCheck: boolean }

export const EMPTY_SECTION_STATE: IfrsSectionState = { text: '', approvedAt: null, needsCheck: false }

export function sectionStatus(section: IfrsSection, context: Context, state: IfrsSectionState): IfrsSectionStatus {
  if (state.approvedAt) return state.needsCheck ? 'check_again' : 'approved'
  const progress = sectionProgress(section, context)
  const written = state.text.trim() !== ''
  if (!written && progress.answered === 0) return 'not_started'
  if (!progress.complete) return 'needs_information'
  return written ? 'to_review' : 'ready_to_write'
}

/** Why a section can't be approved yet, or null when it can */
export function approvalProblem(section: IfrsSection, context: Context, state: IfrsSectionState): string | null {
  const status = sectionStatus(section, context, state)
  if (status === 'approved') return 'This section is already approved.'
  const { missing } = sectionProgress(section, context)
  if (missing.length > 0) {
    return missing.length === 1 ? 'One question still needs an answer.' : `${missing.length} questions still need an answer.`
  }
  if (state.text.trim() === '') return 'Write the section text first.'
  return null
}

/* ---------- AI drafts ---------- */

export const IFRS_AI_LIMITS = {
  /** Paragraphs of one AI draft, and characters per paragraph */
  paragraphs: 12,
  paragraphLength: 3_000,
  /** "Change with AI": what to change, in the person's words */
  requestLength: 300,
} as const

/**
 * Whether the AI has something to write a section from: at least one answer.
 * (The greenhouse gas section also has the company's figures: the API allows
 * it with verified entries alone.)
 */
export const hasAnswers = (section: IfrsSection, context: Context) => sectionProgress(section, context).answered > 0

/** The questions a report asks, by answer key: what the settings change compares */
export function askedKeys(type: IfrsReportType, reliefs: IfrsReliefUse[], answers: IfrsAnswers) {
  return new Map(
    IFRS_SECTIONS.map((section) => [
      section.id,
      includesLevel(type, section.level)
        ? askedQuestions(section, { setup: { type, reliefs }, answers }).map((question) => question.key).join(',')
        : '',
    ]),
  )
}
