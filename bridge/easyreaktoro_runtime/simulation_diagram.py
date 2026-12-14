"""Independent, finite-composition equilibrium grids and auditable reservoirs.

Grid cells show sampled predominance, not analytical Act2 stability boundaries.
Coordinates are prescribed conditions. Each accepted state verifies both the
actual targets and element/charge balances, including every external exchange.
"""
from __future__ import annotations
import copy
import math
from .errors import BridgeError, require

VARIABLES = {'temperature', 'pressure', 'ph', 'eh', 'pe', 'activity', 'fugacity', 'composition'}
MAX_ROWS = 500_000


def check(ok, message):
    require(ok, 'DIAGRAM_INPUT', 'error.simulationInput', message.rsplit(' / ', 1)[-1])


def identity(condition):
    return (condition['variable'], condition.get('species', '') if condition['variable'] in ('activity', 'fugacity') else condition.get('material_id', '') if condition['variable'] == 'composition' else '')


def axis_values(axis):
    count, lo, hi = axis['count'], axis['min'], axis['max']
    if axis.get('scale', 'linear') == 'log':
        a, b = math.log10(lo), math.log10(hi)
        return [lo if i == 0 else hi if i == count-1 else 10**(a+(b-a)*i/(count-1)) for i in range(count)]
    return [lo if i == 0 else hi if i == count-1 else lo+(hi-lo)*i/(count-1) for i in range(count)]


def composition_portions(d):
    """Maximum effective dose; a composition axis may start at zero."""
    portions = dict(d['compositions'])
    portions.update({c['material_id']: c.get('max', c.get('value'))
                     for c in active_conditions(d) if c['variable'] == 'composition'})
    return portions


def base_config(config):
    base = copy.deepcopy(config)
    for key in ('diagram', 'calculation_type', 'schedule', 'loops', 'reaction_stages', 'equilibrium_constraints'):
        base.pop(key, None)
    d = config['diagram']
    initial = {v: next((c['value'] for c in d['fixed'] if c['variable'] == v), default) for v, default in [('temperature', 25.), ('pressure', 1.)]}
    for axis in (d['x'], d['y']):
        if axis['variable'] in initial: initial[axis['variable']] = axis['min']
    base['points'] = [dict(id='grid', label='Grid', temperature_c=initial['temperature'], pressure_bar=initial['pressure'])]
    base['cycles'] = 1
    portions = composition_portions(d)
    base['routes'] = [dict(id='grid-'+m['id'], source='material', material_id=m['id'], phase='all', fraction=portions.get(m['id'], 0), fallback='none', fallback_fraction=0, when='always') for m in base['materials']]
    return base


def validate_diagram(config, records):
    d = config.get('diagram')
    check(isinstance(d, dict) and d.get('version') == 1, 'Invalid predominance diagram settings / 优势图设置无效。')
    check(d.get('view') in ('aqueous', 'assemblage'), 'Choose aqueous predominance or mineral assemblages / 请选择水相优势区或矿物组合。')
    by_name = {r['name']: r for r in records}
    selected = [by_name[n] for n in config.get('species', []) if n in by_name]
    materials = {m['id'] for m in config.get('materials', [])}
    compositions = d.get('compositions')
    check(isinstance(compositions, dict) and set(compositions) <= materials, 'A diagram composition no longer exists / 优势图引用的 composition 已不存在。')
    fixed = d.get('fixed')
    check(isinstance(fixed, list) and len(fixed) <= 20, 'Invalid fixed conditions / 固定条件无效。')
    for c in [d.get('x'), d.get('y'), *fixed]:
        check(isinstance(c, dict) and c.get('variable') in VARIABLES, 'Choose a supported axis or condition / 请选择有效变量。')
    # Retained fixed-value drafts do not constrain an axis. Validate only the
    # effective conditions; switching back makes the retained draft active again.
    active = active_conditions(d)
    controlled = {c.get('material_id') for c in active if c['variable'] == 'composition'}
    check(all(type(v) in (int, float) and math.isfinite(v) and v >= 0 for mid, v in compositions.items() if mid not in controlled), 'Composition portions must be finite and nonnegative / composition 份数须为非负有限数。')
    for c in active:
        v = c['variable']
        if v in ('activity', 'fugacity'):
            rec = by_name.get(c.get('species'))
            check(rec is not None and not rec.get('disabled'), 'The selected reservoir species is unavailable / 交换 species 不可用。')
            check((v == 'fugacity' and rec['state'] == 'Gas' and rec.get('charge', 0) == 0) or (v == 'activity' and rec['name'] in config['species'] and rec['state'] == 'Aqueous'), 'Activity requires a selected aqueous species; fugacity requires a neutral gas / activity 需选水相 species；fugacity 需选中性气体。')
        if v == 'composition':
            check(c.get('material_id') in materials, 'Choose an existing composition / 请选择现有 composition。')
        values = [c.get('min'), c.get('max')] if c is d['x'] or c is d['y'] else [c.get('value')]
        check(all(type(x) in (int, float) and math.isfinite(x) for x in values), 'Fill in finite condition values / 请填写有限的条件数值。')
        check(v != 'temperature' or min(values) > -273.15, 'Temperature must exceed absolute zero / 温度须高于绝对零度。')
        check(v not in ('pressure', 'activity', 'fugacity') or min(values) > 0, 'Pressure, activity and fugacity must be positive / 压力、activity 和 fugacity 须大于零。')
        check(v != 'composition' or min(values) >= 0, 'Composition portions cannot be negative / composition 份数不能为负。')
    axes = [d['x'], d['y']]
    check(identity(axes[0]) != identity(axes[1]), 'The two axes must control different quantities / 横纵轴不能控制同一个量。')
    for a in axes:
        check(type(a.get('count')) is int and 2 <= a['count'] <= 201 and a['min'] < a['max'], 'Each axis needs an increasing range and 2–201 nodes / 每轴范围须递增，并设置 2–201 个点。')
        check(a.get('scale', 'linear') in ('linear', 'log') and (a.get('scale') != 'log' or a['min'] > 0), 'A logarithmic axis needs positive bounds / 对数轴范围须大于零。')
        check(a['variable'] not in ('ph', 'pe', 'eh', 'temperature') or a.get('scale', 'linear') == 'linear', 'Use linear spacing for pH, pe, Eh and temperature / pH、pe、Eh 和温度使用线性刻度。')
    total = axes[0]['count'] * axes[1]['count']
    check(total <= 20000 and total * len(config['species']) <= MAX_ROWS, 'This grid exceeds 20,000 nodes or 500,000 species rows; reduce the resolution / 网格超过 20,000 点或 500,000 条 species 记录，请降低分辨率。')
    active = active_conditions(d)
    ids = [identity(c) for c in active]
    check(len(ids) == len(set(ids)), 'Fixed conditions contain duplicates / 固定条件重复。')
    check(not {'eh', 'pe'} <= {c['variable'] for c in active}, 'Eh and pe specify the same redox potential; use only one / Eh 与 pe 控制同一氧化还原电位，请只选一个。')
    check({'temperature', 'pressure'} <= {c['variable'] for c in active}, 'Set temperature and pressure as axes or fixed conditions / 请指定温度和压力。')
    effective_portions = composition_portions(d)
    inputs = [row for material in config['materials'] if effective_portions.get(material['id'], 0) > 0
              for row in material['inputs']
              if type(row.get('amount')) in (int, float) and math.isfinite(row['amount']) and row['amount'] > 0]
    check(bool(inputs), 'No material is supplied by these settings. Set positive portions for a composition containing material. / 当前设置没有实际投料。请给含有物质的 composition 设置大于 0 的份数。')
    from .simulation import is_water
    waters = [r['name'] for r in selected if is_water(r)]
    if len(waters) == 1:
        check(any(row['species'] == waters[0] for row in inputs), 'The active inputs contain no water solvent. Include a composition with a positive amount of water solvent. / 当前投料不含水溶剂。请加入含正量水溶剂的 composition。')
    if d['view'] == 'aqueous':
        check(isinstance(d.get('element'), str) and any(d['element'] in r.get('composition', {}) and r['state'] in ('Aqueous', 'Liquid') for r in selected), 'Choose an element present in the selected aqueous species / 请选择所选水相 species 中的元素。')
    else:
        check(any(r['state'] in ('Solid', 'CrystallineSolid') for r in selected), 'Select minerals to map their assemblages / 请先选择要计算的矿物。')
    threshold = d.get('mineral_threshold_mol', 1e-10)
    check(type(threshold) in (float, int) and math.isfinite(threshold) and 1e-20 <= threshold <= 1, 'Mineral reporting threshold must be between 1e-20 and 1 mol / 矿物报告阈值须在 1e-20 至 1 mol 之间。')
    if any(c['variable'] == 'ph' for c in active):
        check(sum(r['state'] == 'Aqueous' and r.get('composition') == {'H': 1} and r.get('charge') == 1 for r in selected) == 1, 'pH requires exactly one aqueous H+ species / pH 需要唯一的水相 H+ species。')
    if charged_reservoirs(active, by_name):
        balancing = by_name.get(d.get('charge_balance_species'))
        check(balancing is not None and balancing['name'] in config['species'] and balancing['state'] == 'Aqueous' and balancing.get('charge', 0) != 0, 'Choose a charge-balancing aqueous species / 请选择维持电中性的水相离子。')
    return d


def active_conditions(d):
    axis_ids = {identity(d['x']), identity(d['y'])}
    return [c for c in d['fixed'] if identity(c) not in axis_ids] + [d['x'], d['y']]


def charged_reservoirs(conditions, records):
    return any(c['variable'] in ('ph', 'eh', 'pe') or c['variable'] == 'activity' and records.get(c.get('species'), {}).get('charge', 0) for c in conditions)


def metadata(config, records):
    d = config['diagram']
    fixed = [c for c in active_conditions(d) if c is not d['x'] and c is not d['y']]
    controlled = {c.get('material_id') for c in active_conditions(d) if c['variable'] == 'composition'}
    return {**{k:copy.deepcopy(v) for k,v in d.items() if k not in ('axis_history','fixed','compositions')},
            'fixed': copy.deepcopy(fixed), 'compositions': {mid:n for mid,n in d['compositions'].items() if mid not in controlled},
            'material_names': {m['id']: m['name'] for m in config['materials']},
            'x_values': axis_values(d['x']), 'y_values': axis_values(d['y']),
            'species_composition': {r['name']: r.get('composition', {}) for r in records if r['name'] in config['species']},
            'method': 'Independent finite-composition equilibria; sampled cells, not exact phase boundaries', 'aqueous_floor_mol': 1e-20}


class DiagramConstraints:
    """Native chemical-potential targets plus explicit charge compensation.

pH exchanges H+, Eh/pe exchange electrons, activities/fugacities exchange the
corresponding formula. If a charged reservoir is present, charge is constrained
to zero and the user-selected counterion is the additional open component.
"""
    def __init__(self, sim, d):
        self.sim, self.d = sim, d
        self.rows = [dict(c, id='diagram-'+str(i), kind=c['variable']) for i, c in enumerate(active_conditions(d)) if c['variable'] not in ('temperature', 'pressure', 'composition')]
        self.exchange = sim.np.zeros(len(sim.components))
        self.last = []
        self.specs = sim.r.EquilibriumSpecs(sim.system)
        self.specs.temperature(); self.specs.pressure()
        self.balance_species = None
        for c in self.rows:
            v = c['variable']
            if v == 'ph': self.specs.pH(); c['exchange_name'] = 'H+'; c['composition'] = {'H': 1, 'charge': 1}
            elif v in ('eh', 'pe'):
                getattr(self.specs, 'Eh' if v == 'eh' else 'pE')(); c['exchange_name'] = 'e-'; c['composition'] = {'charge': -1}
            else:
                getattr(self.specs, 'lgActivity' if v == 'activity' else 'fugacity')(c['species'])
                c['exchange_name'] = c['species']; rec = sim.records[c['species']]
                c['composition'] = {**rec['composition'], 'charge': rec.get('charge', 0)}
        if charged_reservoirs(self.rows, sim.records):
            self.balance_species = d['charge_balance_species']
            rec = sim.records[self.balance_species]
            self.balance_formula = str(sim.database.species(self.balance_species).formula())
            self.specs.charge(); self.specs.openTo(self.balance_formula)
            self.rows.append(dict(id='diagram-charge', kind='charge', variable='charge', exchange_name=self.balance_formula,
                                  composition={**rec['composition'], 'charge': rec['charge']}, value=0.))
        self.vectors = sim.np.array([[c['composition'].get(e, 0) for c in self.rows] for e in sim.components], dtype=float)
        if self.rows:
            check(sim.np.linalg.matrix_rank(self.vectors) == len(self.rows), 'These reservoirs cannot vary independently; change the charge-balancing ion or remove a redundant condition / 这些交换条件不独立，请更换电荷平衡离子或删除重复条件。')
            fitted = sim.formula @ sim.np.linalg.lstsq(sim.formula, self.vectors, rcond=None)[0]
            check(float(sim.np.max(sim.np.abs(fitted-self.vectors))) < 1e-9, 'The selected species cannot represent these reservoir exchanges / 所选 species 无法表示这些外部交换。')
        self.solver = sim.r.EquilibriumSolver(self.specs)
        opts = sim.r.EquilibriumOptions(); opts.epsilon = 1e-30
        self.solver.setOptions(opts)

    def prepare(self, point):
        self.last = []; self.exchange = self.sim.np.zeros(len(self.sim.components))
        return self.specs, self.solver, [(c, point['_conditions'].get(identity(c), c.get('value', 0.))) for c in self.rows]

    def validate_input(self, target_components, active):
        if not self.rows: return
        np = self.sim.np
        projection = self.vectors @ np.linalg.lstsq(self.vectors, target_components, rcond=None)[0]
        check(float(np.max(np.abs(target_components-projection))) > np.finfo(float).eps * max(self.vectors.shape) * float(np.max(np.abs(target_components))) * 10,
              'Keep at least one closed component to determine the system size / 至少保留一个封闭组分确定体系总量。')

    def set_conditions(self, conditions, active):
        for c, value in active:
            v = c['variable']
            if v == 'ph': conditions.pH(value)
            elif v == 'eh': conditions.Eh(value, 'V')
            elif v == 'pe': conditions.pE(value)
            elif v == 'charge': conditions.charge(0., 'mol')
            elif v == 'activity': conditions.lgActivity(c['species'], math.log10(value))
            else: conditions.fugacity(c['species'], value, 'bar')

    def audit(self, work, active):
        sim, np = self.sim, self.sim.np
        props = sim.r.ChemicalProps(work)
        aq = sim.r.AqueousProps(work) if any(c['variable'] in ('ph','eh','pe') for c,_ in active) else None
        self.last = []; self.exchange = np.zeros(len(sim.components))
        for c, target in active:
            v = c['variable']
            amount = float(work.equilibrium().titrantAmount(c['exchange_name']))
            if v == 'ph': actual = float(aq.pH())
            elif v == 'eh': actual = float(aq.Eh())
            elif v == 'pe': actual = float(aq.pE())
            elif v == 'charge': actual = float(sim.formula[-1] @ np.asarray(work.speciesAmounts(), dtype=float))
            elif v == 'activity': actual = 10**float(props.speciesActivityLg(c['species']))
            else:
                rec = sim.database.species(c['species'])
                vector = np.array([c['composition'].get(e, 0) for e in sim.components])
                amounts = np.asarray(work.speciesAmounts(), dtype=float)
                basis, rank = [], 0
                for index in np.argsort(-amounts):
                    if amounts[index] <= 0: continue
                    trial = basis+[int(index)]; nr = np.linalg.matrix_rank(sim.formula[:, trial])
                    if nr > rank: basis, rank = trial, nr
                coefficients = np.linalg.lstsq(sim.formula[:, basis], vector, rcond=None)[0]
                check(float(np.max(np.abs(sim.formula[:, basis] @ coefficients-vector))) < 1e-9, 'Cannot verify gas reservoir / 无法核对气体交换。')
                mu = float(coefficients @ np.asarray(props.speciesChemicalPotentials(), dtype=float)[basis])
                actual = math.exp((mu-float(rec.props(props.temperature(), props.pressure()).G0))/(float(sim.r.universalGasConstant)*float(props.temperature())))
            residual = math.log10(actual/target) if v in ('activity', 'fugacity') and actual > 0 else actual-target
            check(math.isfinite(actual) and math.isfinite(amount) and abs(residual) <= (sim.tolerance if v == 'charge' else 1e-6), f'{v}: target {target:g}, actual {actual:g}; equilibrium target not met.')
            self.exchange += np.array([c['composition'].get(e, 0) for e in sim.components])*amount
            self.last.append(dict(constraint_id=c['id'], kind=v, subject=c.get('species', self.balance_species if v == 'charge' else v), target=target, actual=actual,
                                  unit={'eh':'V','fugacity':'bar','charge':'mol'}.get(v,''), residual=residual, residual_kind='log10_ratio' if v in ('activity','fugacity') else 'difference',
                                  exchange_formula=c['exchange_name'], exchange_mol=amount, cumulative_exchange_mol=amount))
        return self.exchange

    def collect(self, summary):
        for row in self.last:
            for key in ('target','actual','exchange_mol'):
                summary[row['constraint_id']+'_'+key] = row[key]
        return [dict(row) for row in self.last]


def classify(rows, d, records):
    if d['view'] == 'assemblage':
        names = sorted(r['species'] for r in rows if r['phase_type'] == 'mineral' and r['amount_mol'] > d.get('mineral_threshold_mol', 1e-10))
        return json_names(names), None
    weights = [(r['species'], r['amount_mol']*records[r['species']].get('composition', {}).get(d['element'], 0)) for r in rows if r['phase_type'] == 'aqueous']
    total = sum(n for _, n in weights)
    if total <= 1e-20: return '', None
    maximum = max(n for _, n in weights)
    winners = sorted(n for n, w in weights if w > 0 and abs(w-maximum) <= maximum*1e-6)
    return json_names(winners), maximum/total


def json_names(names):
    import json
    return json.dumps(names, ensure_ascii=False)


def grid_conditions(d, x, y):
    values = {identity(c): c['value'] for c in d['fixed']}
    values[identity(d['x'])], values[identity(d['y'])] = x, y
    return values


def run_diagram(sim, emit):
    d = sim.diagram
    xs, ys = axis_values(d['x']), axis_values(d['y'])
    failed = 0
    for iy, y in enumerate(ys):
        for ix, x in enumerate(xs):
            values = grid_conditions(d, x, y)
            point = dict(id=f'grid-{iy}-{ix}', label=f'{ix+1}, {iy+1}', temperature_c=values[('temperature','')], pressure_bar=values[('pressure','')], _conditions=values)
            common = dict(run_index=iy*len(xs)+ix, pass_=iy+1, step=ix+1)
            amounts = {}
            for mid, material in sim.materials.items():
                fraction = values.get(('composition', mid), d['compositions'].get(mid, 0))
                for name, amount in material.items(): amounts[name] = amounts.get(name, 0)+fraction*amount
            fluid = {n:a for n,a in amounts.items() if n not in sim.groups['mineral']}
            rock = {n:a for n,a in amounts.items() if n in sim.groups['mineral']}
            sim.progress(stage='solving', message=f'网格 {iy+1}/{len(ys)} × {ix+1}/{len(xs)}')
            try:
                # A new state at every node: no neighbour's species inventory or
                # mutable solver guess can become material at this node.
                work, target, delta, method = sim.solve(fluid, rock, point)
                record = sim.collect(work, target, delta, method, fluid, rock, point, iy+1, ix+1, common['run_index'])
                category, share = classify(record['species'], d, sim.records)
                error, status = '', 'ok'
            except InterruptedError:
                raise
            except Exception as exc:
                failed += 1; error, status = str(exc)[-2000:], 'failed'
                category, share = '', None
                base = dict(run_index=common['run_index'], **{'pass':iy+1}, step=ix+1, point_id=point['id'], point_label=point['label'], temperature_c=point['temperature_c'], pressure_bar=point['pressure_bar'])
                summary = {**base, 'pH':None, 'Eh_V':None, 'ionic_strength_molal':None, 'water_activity':None, 'water_mass_kg':None, 'max_component_balance_error_mol':None, 'initial_guess':'failed'}
                if sim.dynamic:
                    # Same columns as collect, without pretending a failed state
                    # has numerical aqueous properties.
                    summary.update({k:None for k in sim.dynamic.activate(point['temperature_c'], point['pressure_bar'])})
                    summary['paired_nacl_ionic_strength_fraction'] = None
                rows = [{**base, 'species':n, 'formula':sim.records[n].get('formula',''), 'phase_type':p, 'inlet_amount_mol':amounts.get(n,0), 'amount_mol':None, 'delta_amount_mol':None, 'molality':None, 'activity':None, 'activity_coefficient':None} for p,names in sim.groups.items() for n in names]
                for c in sim.constraints.rows:
                    for key in ('target','actual','exchange_mol'): summary[c['id']+'_'+key] = None
                record = dict(summary=summary, species=rows, balances=[])
            record['summary'].update(diagram_ix=ix, diagram_iy=iy, diagram_x=x, diagram_y=y, diagram_status=status, diagram_error=error, diagram_category=category, diagram_share=share)
            emit(record)
            sim.progress(completed=common['run_index']+1, failed_points=failed)
    from .elements import build_element_basis
    return dict(config=sim.original_config, element_basis=build_element_basis(sim),
                diagram=metadata(sim.original_config, list(sim.records.values())), ion_size_audit=sim.audit, process_balance=[], warnings=[f'{failed} 个网格点失败。'] if failed else [], failed_points=failed, runtime_version=sim.r.__version__, method='Independent finite-composition Gibbs-energy equilibria')
