use super::*;
use triviumdb::{BatchSearchConfig, EdgeDirection, Filter, SearchConfig, SearchHit};

pub(super) fn vector<T: VectorType>(raw: &Value) -> Result<Vec<T>> {
    raw.as_array()
        .ok_or_else(|| invalid("向量必须为数组"))?
        .iter()
        .map(|v| {
            if let Value::Number(n) = v {
                return T::from_json_number(n);
            }
            if std::any::TypeId::of::<T>() == std::any::TypeId::of::<u64>() {
                if let Some(s) = v.as_str() {
                    return T::from_json_number(&core::parse_id(s)?.into());
                }
            }
            Err(invalid("向量分量无效"))
        })
        .collect()
}
fn config(v: Option<&Value>) -> Result<SearchConfig> {
    let mut c = SearchConfig::default();
    let Some(value) = v else { return Ok(c) };
    for (name, v) in value
        .as_object()
        .ok_or_else(|| invalid("检索配置必须是对象"))?
    {
        macro_rules! assign { ($($key:literal => $field:ident),*) => {
            match name.as_str() {
                $($key => c.$field=serde_json::from_value(v.clone()).map_err(|_|invalid(format!("无效的检索参数 {name}")))?),*,
                "edgeDirection" => c.edge_direction=match v.as_str() {Some("incoming")=>EdgeDirection::Incoming,Some("outgoing")=>EdgeDirection::Outgoing,Some("both")=>EdgeDirection::Both,_=>return Err(invalid("无效的边方向"))},
                "payloadFilter" => c.payload_filter=if v.is_null(){None}else{Some(Filter::from_json(v).map_err(invalid)?)},
                _=>return Err(invalid(format!("未知的检索参数 {name}"))),
            }
        } }
        assign!("topK"=>top_k,"recallK"=>recall_k,"rerankK"=>rerank_k,"annRerankLimit"=>ann_rerank_limit,"expandDepth"=>expand_depth,"expandLabels"=>expand_labels,"maxEdgesPerNode"=>max_edges_per_node,"minEdgeWeight"=>min_edge_weight,"minScore"=>min_score,"teleportAlpha"=>teleport_alpha,"enableAdvancedPipeline"=>enable_advanced_pipeline,"enableSparseResidual"=>enable_sparse_residual,"fistaLambda"=>fista_lambda,"fistaThreshold"=>fista_threshold,"enableDpp"=>enable_dpp,"dppQualityWeight"=>dpp_quality_weight,"enableRefractoryFatigue"=>enable_refractory_fatigue,"enableInverseInhibition"=>enable_inverse_inhibition,"lateralInhibitionThreshold"=>lateral_inhibition_threshold,"forceBruteForce"=>force_brute_force,"textBoost"=>text_boost,"enableTextHybridSearch"=>enable_text_hybrid_search,"bm25K1"=>bm25_k1,"bm25B"=>bm25_b,"diffusionBias"=>diffusion_bias);
    }
    Ok(c)
}
fn hits(rows: Vec<SearchHit>) -> Value {
    Value::Array(
        rows.into_iter()
            .map(|h| json!({"id":h.id.to_string(),"score":h.score,"payload":h.payload}))
            .collect(),
    )
}
pub(super) const OPERATIONS: &[&str] = &[
    "search",
    "searchExact",
    "searchAdvanced",
    "searchIds",
    "searchGraphFirst",
    "searchBatch",
    "searchIdsBatch",
    "searchHybrid",
    "searchGrouped",
    "searchWithContext",
];
pub(super) fn execute<T: VectorType + Serialize + DeserializeOwned>(
    db: &Database<T>,
    op: &str,
    c: &Value,
) -> Result<Value> {
    let cfg = config(c.get("config"))?;
    let vec = c.get("vector").map(vector::<T>).transpose()?;
    let required = || vec.as_deref().ok_or_else(|| invalid("缺少查询向量"));
    let text = c
        .get("text")
        .map(|v| v.as_str().ok_or_else(|| invalid("检索文本无效")))
        .transpose()?;
    Ok(match op {
        "search" | "searchAdvanced" => hits(db.search_advanced(required()?, &cfg)?),
        "searchIds" => json!(ids(db.search_ids(required()?, &cfg)?)),
        "searchExact" => hits(db.search_exact(required()?, cfg.top_k)?),
        "searchGraphFirst" => hits(db.search_graph_first(
            required()?,
            &core::id_list(&c["anchors"])?,
            cfg.top_k,
            field(c, "maxAnchorNodes")?,
        )?),
        "searchBatch" | "searchIdsBatch" => {
            let vectors = c["vectors"]
                .as_array()
                .ok_or_else(|| invalid("缺少批量查询向量"))?
                .iter()
                .map(vector)
                .collect::<Result<Vec<_>>>()?;
            let batch = BatchSearchConfig {
                parallelism: opt(c, "parallelism")?.unwrap_or_default(),
            };
            if op == "searchBatch" {
                Value::Array(
                    db.search_batch(&vectors, &cfg, &batch)?
                        .into_iter()
                        .map(hits)
                        .collect(),
                )
            } else {
                json!(db
                    .search_ids_batch(&vectors, &cfg, &batch)?
                    .into_iter()
                    .map(ids)
                    .collect::<Vec<_>>())
            }
        }
        "searchHybrid" => {
            if let Some(alpha) = opt(c, "alpha")? {
                hits(db.search_hybrid_weighted(
                    text.ok_or_else(|| invalid("带权检索需要文本"))?,
                    required()?,
                    &cfg,
                    alpha,
                )?)
            } else {
                hits(db.search_hybrid(text, vec.as_deref(), &cfg)?)
            }
        }
        "searchGrouped" => {
            let result = db.search_hybrid_grouped(text, vec.as_deref(), &cfg)?;
            json!({"semanticHits":hits(result.semantic_hits),"graphHits":hits(result.graph_hits)})
        }
        "searchWithContext" => {
            let (rows, ctx) = db.search_hybrid_with_context(text, vec.as_deref(), &cfg)?;
            json!({"hits":hits(rows),"customData":ctx.custom_data,"stageCounts":ctx.stage_counts,"stageTimings":ctx.stage_timings,"observations":ctx.observations})
        }
        _ => return Err(invalid("未知的检索操作")),
    })
}
