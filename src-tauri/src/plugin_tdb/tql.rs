use super::*;
use triviumdb::query::{tql_executor::TqlValue, tql_prepared::PreparedTql};

pub(super) type PlanCache = Option<(String, PreparedTql)>;

pub(super) fn node<T: VectorType>(n: triviumdb::NodeView<T>) -> Result<Value> {
    let vector = n
        .vector
        .into_iter()
        .map(|v| {
            let number = v.to_json_number()?;
            Ok(
                if std::any::TypeId::of::<T>() == std::any::TypeId::of::<u64>() {
                    json!(number.to_string())
                } else {
                    Value::Number(number)
                },
            )
        })
        .collect::<Result<Vec<_>>>()?;
    let edges = n.edges.into_iter().map(|e|json!({"target":e.target_id.to_string(),"label":e.label,"weight":e.weight,"metadata":e.metadata})).collect::<Vec<_>>();
    Ok(json!({"id":n.id.to_string(),"vector":vector,"payload":n.payload,"edges":edges}))
}
fn value<T: VectorType>(v: TqlValue<T>) -> Result<Value> {
    Ok(match v {
        TqlValue::Node(n) => node(n)?,
        TqlValue::Edge(e) => {
            let mut value = json!({"type":"edge","source":e.source_id.to_string(),"target":e.target_id.to_string(),"label":e.label,"weight":e.weight,"metadata":e.metadata});
            if let Some(id) = e.graph_id {
                value["graph_id"] = id.into();
            }
            value
        }
        TqlValue::Int(n) if n.unsigned_abs() > 9_007_199_254_740_991 => json!(n.to_string()),
        TqlValue::Int(n) => json!(n),
        TqlValue::UInt(n) => json!(n.to_string()),
        TqlValue::Float(n) => json!(n),
        TqlValue::String(s) => s.into(),
        TqlValue::Bool(b) => b.into(),
        TqlValue::Path(p) => json!(ids(p)),
        TqlValue::List(l) => Value::Array(l),
        TqlValue::Object(o) => Value::Object(o),
        TqlValue::Null => Value::Null,
    })
}
pub(super) fn execute<T: VectorType + Serialize + DeserializeOwned>(
    db: &mut Database<T>,
    op: &str,
    cmd: &Value,
    control: &QueryControl,
    cache: &mut PlanCache,
) -> Result<Value> {
    let query = cmd["query"]
        .as_str()
        .ok_or_else(|| invalid("缺少 TQL 语句"))?;
    if op == "mutate" {
        if cmd.get("parameters").is_some() {
            return Err(invalid("此版本内核的 TQL 写语句不接受绑定参数"));
        }
        let result = db.tql_mut(query)?;
        return Ok(json!({"affected":result.affected,"createdIds":ids(result.created_ids)}));
    }
    if !cache.as_ref().is_some_and(|(source, _)| source == query) {
        *cache = Some((query.to_owned(), db.prepare_tql(query)?));
    }
    let plan = &cache.as_ref().expect("已编译查询").1;
    let mut columns = plan.result_columns();
    if op == "prepare" {
        return Ok(json!({"columns":columns,"parameters":plan.parameter_names()}));
    }
    let mut parameters = HashMap::new();
    if let Some(values) = cmd.get("parameters") {
        for (name, value) in values
            .as_object()
            .ok_or_else(|| invalid("parameters 必须为对象"))?
        {
            parameters.insert(name.clone(), plan.parameter_from_json(name, value)?);
        }
    }
    let rows = db.execute_prepared_tql_with_control(plan, &parameters, control.clone())?;
    let mut remaining = budget::PACKET;
    let rows = rows
        .into_iter()
        .map(|row| {
            control.check()?;
            let row = row.into_iter()
                .map(|(name, v)| Ok((name, value(v)?)))
                .collect::<Result<serde_json::Map<_, _>>>()?;
            budget::charge(&row, &mut remaining)?;
            Ok(row)
        })
        .collect::<Result<Vec<_>>>()?;
    // EXPLAIN 等语句的实际输出由执行器决定，普通空结果保留编译时列名。
    if let Some(first) = rows.first() {
        if !columns.iter().all(|c| first.contains_key(c)) || columns.len() != first.len() {
            columns = first.keys().cloned().collect();
        }
    }
    Ok(json!({"columns":columns,"rowCount":rows.len(),"rows":rows}))
}
