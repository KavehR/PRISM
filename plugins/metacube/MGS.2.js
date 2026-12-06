export class Gene {
    constructor(identifier) {
        this.id = generateUUID();
        this.identifier = identifier;
    }
}

export class Enzyme {
    constructor(ec_number, subclass = null) {
        this.id = generateUUID();
        this.ec_number = ec_number;
        this.subclass = subclass;
        this.genes = [];
    }
}

export class Reaction {
    constructor(reaction_name, description) {
        this.id = generateUUID();
        this.key = this.id;
        this.name = reaction_name;
        this.type = "reaction";
        this.description = description;
        this.title = reaction_name;
        this.folder = true;
        this.expanded = false;
        this.children = [];
    }
}

export class Pathway {
    constructor(pathway_name, description) {
        this.id = generateUUID();
        this.key = this.id;
        this.name = pathway_name;
        this.type = "pathway";
        this.description = description;
        this.title = pathway_name;
        this.folder = true;
        this.expanded = false;
        this.children = [];
    }
}

export class Metabolism {
    constructor(type) {
        this.id = generateUUID();
        this.title = type;
        this.folder = true;
        this.expanded = true;
        this.children = [];
    }
}

export class Organism {
    constructor(name) {
        this.id = generateUUID();
        this.title = name;
        this.folder = true;
        this.expanded = true;
        this.children = [];
    }
}

export class Metagenome {
    constructor(sample_id) {
        this.id = generateUUID();
        this.title = sample_id;
        this.folder = true;
        this.expanded = true;
        this.children = [];
    }
}

export class Sample {

    constructor(name, file) {
        this.id = generateUUID();
        this.key = this.id;
        this.type = "sample";
        this.file = file
        this.title = name;
        this.folder = true;
        this.expanded = false;
        this.children = [];
    }

    addSample(sample) {
        this.children.push(sample);
    }

    static fromJSON(data) {
        const p = new Sample(/* maybe pass in data.id or name */);
        //console.log("p",p);
        // copy over all your properties:
        Object.assign(p, data);

        //console.log("p", p);
        // if any sub‑objects need their own classes, rehydrate them here
        return p;
    }


}

export class MCProject {
    constructor(name) {
        this.id = generateUUID();
        this.title = name;
        this.folder = true;
        this.expanded = true;
        this.children = [];
        // MetaCube's own Outliner nodes (MetaCube > Create), apart from the samples: mc-outline.js
        this.outline = [];
    }

    reset() {
        this.title = this.name;
        this.folder = true;
        this.expanded = true;
        this.children = [];
        this.outline = [];
        //console.log("New project");
    }

    addMetagenome(metagenome) {
        this.children.push(metagenome);
    }

    addReaction(reaction) {
        this.children.push(reaction);
    }

    addSample(sample) {
        this.children.push(sample);
    }

    static fromJSON(data) {
        const p = new MCProject(/* maybe pass in data.id or name */);
        // copy over all your properties:
        Object.assign(p, data);
        // if any sub‑objects need their own classes, rehydrate them here
        return p;
    }

}

export const ModelClasses = {
    metagenome: Metagenome,
    organism: Organism,
    metabolism: Metabolism,
    pathway: Pathway,
    reaction: Reaction,
    enzyme: Enzyme,
    gene: Gene,
};

export function generateUUID() {
    return ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, c =>
        (c ^ Math.random() * 16 >> c / 4).toString(16)
    );
}
